import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import type { InterfaceAddress, LocalNetworkSnapshot, NetworkStatusKind } from '../shared/types'

export type RawNetworkInterfaces = NodeJS.Dict<NetworkInterfaceInfo[]>

function parseIpv4Octets(address: string): [number, number, number, number] | null {
  const parts = address.split('.')
  if (parts.length !== 4) {
    return null
  }
  const nums = parts.map((p) => Number(p))
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!]
}

export function isCgnatIpv4(address: string): boolean {
  const octets = parseIpv4Octets(address)
  if (!octets) {
    return false
  }
  return octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127
}

export function isPrivateLanIpv4(address: string): boolean {
  const octets = parseIpv4Octets(address)
  if (!octets) {
    return false
  }
  const [a, b] = octets
  if (a === 10) {
    return true
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true
  }
  if (a === 192 && b === 168) {
    return true
  }
  return false
}

export function isLinkLocalIpv4(address: string): boolean {
  const octets = parseIpv4Octets(address)
  return octets !== null && octets[0] === 169 && octets[1] === 254
}

export function isTailscaleIpv6(address: string): boolean {
  return address.toLowerCase().startsWith('fd7a:115c:a1e0:')
}

export function isLinkLocalIpv6(address: string): boolean {
  const lower = address.toLowerCase()
  return (
    lower.startsWith('fe80:') ||
    lower.startsWith('fe8') ||
    lower.startsWith('fe9') ||
    lower.startsWith('fea') ||
    lower.startsWith('feb')
  )
}

function classifyScope(
  address: string,
  family: 'IPv4' | 'IPv6',
  interfaceName: string,
  confirmedTailscaleIps: ReadonlySet<string>
): InterfaceAddress['scope'] {
  if (family === 'IPv4') {
    if (isCgnatIpv4(address)) {
      const isConfirmedTailscale =
        confirmedTailscaleIps.has(address) || /^tailscale/i.test(interfaceName)
      return isConfirmedTailscale ? 'tailscale' : 'cgnat'
    }
    if (isPrivateLanIpv4(address)) {
      return 'lan'
    }
    if (isLinkLocalIpv4(address)) {
      return 'link-local'
    }
    return 'global'
  }
  if (isTailscaleIpv6(address)) {
    return 'tailscale'
  }
  if (isLinkLocalIpv6(address)) {
    return 'link-local'
  }
  return 'global'
}

function normalizeFamily(family: string | number): 'IPv4' | 'IPv6' | null {
  if (family === 'IPv4' || family === 4) {
    return 'IPv4'
  }
  if (family === 'IPv6' || family === 6) {
    return 'IPv6'
  }
  return null
}

/** Pure analyzer over os.networkInterfaces() — strictly network addresses, zero CPU/RAM/Disk. */
export function analyzeNetworkInterfaces(
  raw: RawNetworkInterfaces,
  options?: { nowMs?: number; platform?: string; tailscaleSelfIps?: readonly string[] }
): LocalNetworkSnapshot {
  const lanIpv4: InterfaceAddress[] = []
  const tailscaleIpv4: InterfaceAddress[] = []
  const tailscaleIpv6: InterfaceAddress[] = []
  const cgnatIpv4: InterfaceAddress[] = []
  const otherAddresses: InterfaceAddress[] = []
  const activeInterfaces = new Set<string>()
  const seen = new Set<string>()
  const confirmedTailscaleIps = new Set(options?.tailscaleSelfIps ?? [])

  for (const [interfaceName, entries] of Object.entries(raw)) {
    if (!entries) {
      continue
    }
    for (const entry of entries) {
      if (entry.internal) {
        continue
      }
      const family = normalizeFamily(entry.family)
      if (!family || !entry.address) {
        continue
      }
      const address = entry.address.split('%')[0] ?? entry.address
      const dedupeKey = `${interfaceName}|${family}|${address}`
      if (seen.has(dedupeKey)) {
        continue
      }
      seen.add(dedupeKey)

      const scope = classifyScope(address, family, interfaceName, confirmedTailscaleIps)
      if (scope === 'link-local') {
        continue
      }

      activeInterfaces.add(interfaceName)
      const record: InterfaceAddress = { interfaceName, address, family, scope }
      if (family === 'IPv4' && scope === 'lan') {
        lanIpv4.push(record)
      } else if (family === 'IPv4' && scope === 'tailscale') {
        tailscaleIpv4.push(record)
      } else if (family === 'IPv4' && scope === 'cgnat') {
        cgnatIpv4.push(record)
      } else if (family === 'IPv6' && scope === 'tailscale') {
        tailscaleIpv6.push(record)
      } else {
        otherAddresses.push(record)
      }
    }
  }

  const hasNonTailscale = lanIpv4.length > 0 || cgnatIpv4.length > 0 || otherAddresses.length > 0
  const hasTailscale = tailscaleIpv4.length > 0 || tailscaleIpv6.length > 0

  let status: NetworkStatusKind
  if (hasNonTailscale) {
    status = 'online'
  } else if (hasTailscale) {
    status = 'tailscale-only'
  } else {
    status = 'offline'
  }

  return {
    status,
    checkedAt: options?.nowMs ?? Date.now(),
    platform: options?.platform ?? process.platform,
    activeInterfaceCount: activeInterfaces.size,
    lanIpv4,
    tailscaleIpv4,
    tailscaleIpv6,
    cgnatIpv4,
    otherAddresses
  }
}

export function readLocalNetworkSnapshot(
  tailscaleSelfIps?: readonly string[]
): LocalNetworkSnapshot {
  return analyzeNetworkInterfaces(networkInterfaces(), { tailscaleSelfIps })
}
