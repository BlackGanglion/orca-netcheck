import type {
  ActiveSessionPathKind,
  ConfiguredPathKind,
  ConnectionEvidence,
  MachineKind,
  ObservedSshTunnelEvidence,
  ProbeSourceKind,
  TailscalePeerPathKind
} from '../shared/types'
import { isCgnatIpv4, isPrivateLanIpv4, isTailscaleIpv6 } from './network-interfaces.ts'

export type TailscalePeerRecord = {
  hostName: string
  dnsName: string | null
  tailscaleIps: string[]
  online: boolean
  active: boolean
  curAddr: string | null
  relay: string | null
}

export type TailscaleStatusSnapshot = {
  available: boolean
  disabled?: boolean
  selfIps: string[]
  peers: TailscalePeerRecord[]
}

export type EndpointClassificationInput = {
  kind: MachineKind
  label: string
  endpoint: string | null
  connectionDependency?: string | null
  connected: boolean | null
  remoteProbeEnabled?: boolean
  windowsUnsupported?: boolean
  source: 'host-api' | 'orca-cli' | 'local'
  tailscaleStatus: TailscaleStatusSnapshot | null
  sshTunnel?: ObservedSshTunnelEvidence | null
}

function isLoopbackHost(host: string): boolean {
  const lower = host.toLowerCase()
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1' || lower === '[::1]'
}

function extractHostFromEndpoint(endpoint: string): string | null {
  const trimmed = endpoint.trim()
  if (!trimmed) {
    return null
  }
  if (trimmed.startsWith('orca-relay:')) {
    return trimmed
  }
  try {
    const parsed = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`)
    return parsed.hostname.replace(/^\[|\]$/g, '')
  } catch {
    return null
  }
}

export function redactEndpoint(endpoint: string | null): string | null {
  if (!endpoint) {
    return null
  }
  const trimmed = endpoint.trim()
  if (!trimmed) {
    return null
  }
  if (trimmed.startsWith('orca-relay:')) {
    return trimmed
  }
  try {
    const parsed = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`)
    const port = parsed.port ? `:${parsed.port}` : ''
    return `${parsed.protocol}//${parsed.hostname}${port}`
  } catch {
    return null
  }
}

function normalizeFqdn(value: string): string {
  return value.trim().toLowerCase().replace(/\.+$/, '')
}

/** Matches a Tailscale peer strictly by exact Tailscale IP or exact full DNSName (never display label). */
function findMatchingTailscalePeer(
  host: string | null,
  status: TailscaleStatusSnapshot | null
): TailscalePeerRecord | null {
  if (!status || !status.available || !host) {
    return null
  }
  const normalizedHost = normalizeFqdn(host)
  if (!normalizedHost) {
    return null
  }

  // Exact IP match always takes precedence
  for (const peer of status.peers) {
    if (peer.tailscaleIps.some((ip) => ip.trim().toLowerCase() === normalizedHost)) {
      return peer
    }
  }

  // Exact full DNS name match (e.g. dev-tokyo.tailnet.ts.net)
  for (const peer of status.peers) {
    if (peer.dnsName && normalizeFqdn(peer.dnsName) === normalizedHost) {
      return peer
    }
  }

  return null
}

export function classifyConfiguredPath(
  kind: MachineKind,
  endpoint: string | null,
  connectionDependency: string | null | undefined,
  matchedPeer: TailscalePeerRecord | null
): ConfiguredPathKind {
  if (kind === 'local') {
    return 'local'
  }
  if (connectionDependency === 'ssh-tunnel') {
    return 'ssh-tunnel'
  }
  if (kind === 'ssh') {
    return 'ssh-target'
  }
  if (!endpoint) {
    return 'unknown'
  }
  const trimmed = endpoint.trim()
  if (trimmed.startsWith('orca-relay:')) {
    return 'orca-relay'
  }
  const host = extractHostFromEndpoint(trimmed)
  if (!host) {
    return 'unknown'
  }
  // Loopback endpoint for a paired remote runtime represents local SSH/tunnel forwarding, never direct local
  if (isLoopbackHost(host)) {
    return 'ssh-tunnel'
  }
  if (isPrivateLanIpv4(host)) {
    return 'lan-direct'
  }
  if (isTailscaleIpv6(host)) {
    return 'tailscale-direct'
  }
  if (isCgnatIpv4(host)) {
    // 100.64.0.0/10 is RFC 6598 CGNAT; only assert Tailscale when matched to a Tailscale peer
    return matchedPeer ? 'tailscale-direct' : 'cgnat-vpn'
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    return 'public-direct'
  }
  if (normalizeFqdn(host).endsWith('.ts.net') && matchedPeer) {
    return 'tailscale-direct'
  }
  return 'custom-host'
}

export function buildConnectionEvidence(input: EndpointClassificationInput): ConnectionEvidence {
  if (input.kind === 'local') {
    const selfIp = input.tailscaleStatus?.selfIps[0] ?? null
    const tsKind: TailscalePeerPathKind = input.tailscaleStatus?.disabled
      ? 'disabled'
      : input.tailscaleStatus?.available
        ? selfIp
          ? 'local-active'
          : 'not-matched'
        : 'unavailable'
    return {
      orcaConfigured: {
        kind: 'local',
        endpointRedacted: null,
        source: 'local'
      },
      activeSession: {
        kind: 'local',
        verified: true
      },
      tailscalePeer: {
        kind: tsKind,
        peerIp: selfIp,
        derpRegion: null,
        curAddrPresent: false
      },
      sshAuth: {
        kind: 'not-applicable'
      },
      probeSource: {
        kind: 'local-desktop-worker'
      }
    }
  }

  const host = input.endpoint ? extractHostFromEndpoint(input.endpoint) : null
  const sshTunnel = input.sshTunnel ?? null
  const tsLookupHost =
    sshTunnel?.verified && sshTunnel.tailscalePeerIp ? sshTunnel.tailscalePeerIp : host
  const matchedPeer = findMatchingTailscalePeer(tsLookupHost, input.tailscaleStatus)
  const configuredKind = classifyConfiguredPath(
    input.kind,
    input.endpoint,
    input.connectionDependency,
    findMatchingTailscalePeer(host, input.tailscaleStatus)
  )

  let activeSessionKind: ActiveSessionPathKind =
    input.connected === false ? 'not-connected' : 'unknown'
  let activeSessionVerified = false
  if (input.connected !== false && sshTunnel?.verified) {
    if (sshTunnel.transport === 'lan-direct') {
      activeSessionKind = 'ssh-lan'
      activeSessionVerified = true
    } else if (
      sshTunnel.transport === 'tailscale-udp' ||
      sshTunnel.transport === 'tailscale-derp' ||
      sshTunnel.transport === 'tailscale-other'
    ) {
      activeSessionKind = 'ssh-tailscale'
      activeSessionVerified = true
    }
  }

  let tailscaleKind: TailscalePeerPathKind
  if (input.tailscaleStatus?.disabled) {
    tailscaleKind = 'disabled'
  } else if (!input.tailscaleStatus || !input.tailscaleStatus.available) {
    tailscaleKind = 'unavailable'
  } else if (!matchedPeer) {
    tailscaleKind = 'not-matched'
  } else if (matchedPeer.active && matchedPeer.curAddr) {
    tailscaleKind = 'direct-udp'
  } else if (matchedPeer.active && !matchedPeer.curAddr && matchedPeer.relay) {
    tailscaleKind = 'derp-relay'
  } else {
    tailscaleKind = 'peer-inactive'
  }

  const probeSourceKind: ProbeSourceKind =
    input.connected === false
      ? 'unavailable-remote-not-connected'
      : input.kind === 'ssh'
        ? 'unavailable-ssh-minimal-perms'
        : input.windowsUnsupported
          ? 'unavailable-windows-unsupported'
          : input.remoteProbeEnabled
            ? 'paired-orca-remote-terminal'
            : 'paired-remote-opt-in-disabled'

  return {
    orcaConfigured: {
      kind: configuredKind,
      endpointRedacted: redactEndpoint(input.endpoint),
      source: input.source
    },
    activeSession: {
      kind: activeSessionKind,
      verified: activeSessionVerified
    },
    tailscalePeer: {
      kind: tailscaleKind,
      peerIp: matchedPeer?.tailscaleIps[0] ?? null,
      derpRegion: tailscaleKind === 'derp-relay' ? (matchedPeer?.relay ?? null) : null,
      curAddrPresent: Boolean(matchedPeer?.curAddr)
    },
    sshAuth: {
      // Never infer SSH authentication mode from an IP or CGNAT range
      kind: input.kind === 'ssh' || configuredKind === 'ssh-tunnel' ? 'unknown' : 'not-applicable'
    },
    ...(sshTunnel ? { sshTunnel } : {}),
    probeSource: {
      kind: probeSourceKind
    }
  }
}
