import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import net from 'node:net'
import { promisify } from 'node:util'
import type { LocalNetworkSnapshot, ObservedSshTunnelEvidence } from '../shared/types'
import type { TailscaleStatusSnapshot } from './connection-path.ts'
import { isCgnatIpv4, isPrivateLanIpv4 } from './network-interfaces.ts'

const execFileAsync = promisify(execFile)

export type TcpListenerRecord = {
  pid: number
  localIp: string
  localPort: number
}

export type TcpEstablishedRecord = {
  pid: number
  localIp: string
  localPort: number
  remoteIp: string
  remotePort: number
}

export type RouteInspectionResult = {
  interfaceName: string | null
  hasGateway: boolean
  isDirectLink: boolean
}

export type SshResolvedConfig = {
  hostname: string | null
  port: number
  hasProxy: boolean
}

export type SshTunnelCandidate = {
  machineId: string
  localPort: number | null
  sshAlias: string | null
  connected: boolean | null
  remoteKnownIps?: readonly string[]
}

export type CorrelateSshTunnelsInput = {
  candidates: readonly SshTunnelCandidate[]
  listeners: readonly TcpListenerRecord[]
  established: readonly TcpEstablishedRecord[]
  sshConfigByAlias: Readonly<Record<string, SshResolvedConfig>>
  localNetwork: LocalNetworkSnapshot
  tailscaleStatus: TailscaleStatusSnapshot | null
  routesByIp: Readonly<Record<string, RouteInspectionResult>>
}

const NON_LAN_IFACE_PATTERN =
  /^(?:utun|tun|tap|wg|tailscale|ppp|lo|ipsec|gif|stf|awdl|llw|bridge|docker|veth|br-|virbr|cni|flannel|zt)/i

export function isDirectLanInterfaceName(name: string | null | undefined): boolean {
  if (!name) {
    return false
  }
  const trimmed = name.trim()
  if (!trimmed) {
    return false
  }
  return !NON_LAN_IFACE_PATTERN.test(trimmed)
}

function isLoopbackIp(ip: string): boolean {
  const lower = ip.trim().toLowerCase()
  return lower === '::1' || lower === 'localhost' || lower.startsWith('127.')
}

function stripHostBrackets(host: string): string {
  return host.replace(/^\[|\]$/g, '').trim()
}

function parseEndpointHostPort(raw: string): { ip: string; port: number } | null {
  const trimmed = raw.trim()
  const v6Match = /^\[([^\]]+)\]:(\d+)$/.exec(trimmed)
  if (v6Match) {
    const port = Number(v6Match[2])
    return Number.isInteger(port) && port > 0 && port <= 65535
      ? { ip: v6Match[1]!.toLowerCase(), port }
      : null
  }
  const idx = trimmed.lastIndexOf(':')
  if (idx <= 0) {
    return null
  }
  const ip = stripHostBrackets(trimmed.slice(0, idx))
  const port = Number(trimmed.slice(idx + 1))
  if (!ip || !Number.isInteger(port) || port <= 0 || port > 65535) {
    return null
  }
  return { ip: ip.toLowerCase(), port }
}

/** Parses `lsof -nP -iTCP` output into local listeners and non-loopback established sockets. */
export function parseLsofTcpOutput(stdout: string): {
  listeners: TcpListenerRecord[]
  established: TcpEstablishedRecord[]
} {
  const listeners: TcpListenerRecord[] = []
  const established: TcpEstablishedRecord[] = []

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('COMMAND')) {
      continue
    }
    const cols = line.split(/\s+/)
    if (cols.length < 9) {
      continue
    }
    const pid = Number(cols[1])
    if (!Number.isInteger(pid) || pid <= 0) {
      continue
    }
    const listenMatch = /\s([^\s]+)\s+\(LISTEN\)$/.exec(line)
    if (listenMatch) {
      const ep = parseEndpointHostPort(listenMatch[1]!)
      if (ep) {
        listeners.push({ pid, localIp: ep.ip, localPort: ep.port })
      }
      continue
    }
    const estMatch = /\s([^\s]+)->([^\s]+)\s+\(ESTABLISHED\)$/.exec(line)
    if (estMatch) {
      const localEp = parseEndpointHostPort(estMatch[1]!)
      const remoteEp = parseEndpointHostPort(estMatch[2]!)
      if (localEp && remoteEp && !isLoopbackIp(remoteEp.ip)) {
        established.push({
          pid,
          localIp: localEp.ip,
          localPort: localEp.port,
          remoteIp: remoteEp.ip,
          remotePort: remoteEp.port
        })
      }
    }
  }

  return { listeners, established }
}

/** Parses macOS `route -n get <ip>` output strictly checking for direct on-link (no gateway) LAN route. */
export function parseMacOsRouteGet(stdout: string): RouteInspectionResult {
  let interfaceName: string | null = null
  let gateway: string | null = null
  let flags = ''

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    const ifMatch = /^interface:\s+(\S+)/i.exec(line)
    if (ifMatch) {
      interfaceName = ifMatch[1]!.trim()
      continue
    }
    const gwMatch = /^gateway:\s+(\S+)/i.exec(line)
    if (gwMatch) {
      gateway = gwMatch[1]!.trim()
      continue
    }
    const flagsMatch = /^flags:\s+<([^>]+)>/i.exec(line)
    if (flagsMatch) {
      flags = flagsMatch[1]!.toUpperCase()
    }
  }

  const flagSet = new Set(flags.split(',').map((f) => f.trim()).filter(Boolean))
  const hasGateway = Boolean(gateway && !gateway.startsWith('link#')) || flagSet.has('GATEWAY')
  const isDirectLink =
    Boolean(interfaceName) &&
    !hasGateway &&
    (flagSet.has('LLINFO') ||
      flagSet.has('CLONING') ||
      flagSet.has('WASCLONED') ||
      Boolean(gateway?.startsWith('link#')))

  return {
    interfaceName,
    hasGateway,
    isDirectLink
  }
}

/** Parses Linux `ip -4 route get <ip>` output strictly checking for direct on-link (no `via`) route. */
export function parseLinuxRouteGet(stdout: string): RouteInspectionResult {
  const firstLine = stdout.split(/\r?\n/).find((l) => l.trim().length > 0) ?? ''
  const devMatch = /\bdev\s+(\S+)/.exec(firstLine)
  const hasGateway = /\bvia\s+\S+/.test(firstLine)
  const interfaceName = devMatch ? devMatch[1]!.trim() : null
  return {
    interfaceName,
    hasGateway,
    isDirectLink: Boolean(interfaceName) && !hasGateway
  }
}

/** Parses `ssh -G <alias>` read-only output (hostname, port, and whether ProxyJump/ProxyCommand is configured). */
export function parseSshGOutput(stdout: string): SshResolvedConfig {
  let hostname: string | null = null
  let port = 22
  let hasProxy = false

  for (const rawLine of stdout.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed) {
      continue
    }
    const spaceIdx = trimmed.indexOf(' ')
    if (spaceIdx <= 0) {
      continue
    }
    const key = trimmed.slice(0, spaceIdx).toLowerCase()
    const val = trimmed.slice(spaceIdx + 1).trim()
    if (key === 'hostname' && val) {
      hostname = stripHostBrackets(val).toLowerCase()
    } else if (key === 'port') {
      const parsedPort = Number(val)
      if (Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535) {
        port = parsedPort
      }
    } else if (
      (key === 'proxyjump' || key === 'proxycommand') &&
      val &&
      val.toLowerCase() !== 'none'
    ) {
      hasProxy = true
    }
  }

  return { hostname, port, hasProxy }
}

function makeUnverified(
  reason: string,
  partial?: Partial<Pick<ObservedSshTunnelEvidence, 'localIp' | 'peerIp' | 'peerPort' | 'routeInterface'>>
): ObservedSshTunnelEvidence {
  return {
    transport: 'unverified',
    verified: false,
    localIp: partial?.localIp ?? null,
    peerIp: partial?.peerIp ?? null,
    peerPort: partial?.peerPort ?? null,
    routeInterface: partial?.routeInterface ?? null,
    tailscalePeerIp: null,
    derpRegion: null,
    reason
  }
}

export function extractLoopbackLocalPort(endpoint: string | null | undefined): number | null {
  if (!endpoint) {
    return null
  }
  const trimmed = endpoint.trim()
  if (!trimmed || trimmed.startsWith('orca-relay:')) {
    return null
  }
  try {
    const parsed = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`)
    const host = stripHostBrackets(parsed.hostname).toLowerCase()
    if (!isLoopbackIp(host)) {
      return null
    }
    const port = Number(parsed.port)
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null
  } catch {
    return null
  }
}

/**
 * Strictly correlates active local SSH tunnel sockets to hosts and classifies ONLY when backed
 * by active socket + verified Tailscale peer OR verified direct on-link LAN route.
 * Never infers from 127.0.0.1, private IP alone, 100.64/10 CGNAT alone, hostname, or utun alone.
 */
export function correlateSshTunnels(
  input: CorrelateSshTunnelsInput
): Record<string, ObservedSshTunnelEvidence> {
  const out: Record<string, ObservedSshTunnelEvidence> = {}

  const listenersByPort = new Map<number, Set<number>>()
  for (const listener of input.listeners) {
    if (!isLoopbackIp(listener.localIp) && listener.localIp !== '*') {
      continue
    }
    let pids = listenersByPort.get(listener.localPort)
    if (!pids) {
      pids = new Set<number>()
      listenersByPort.set(listener.localPort, pids)
    }
    pids.add(listener.pid)
  }

  const establishedByPid = new Map<number, TcpEstablishedRecord[]>()
  for (const sock of input.established) {
    if (isLoopbackIp(sock.remoteIp)) {
      continue
    }
    let list = establishedByPid.get(sock.pid)
    if (!list) {
      list = []
      establishedByPid.set(sock.pid, list)
    }
    list.push(sock)
  }

  // Count how many active tunnel candidates share each listener PID
  const candidatePidByMachine = new Map<string, number>()
  const candidatesPerPid = new Map<number, number>()
  for (const cand of input.candidates) {
    if (cand.connected === false) {
      out[cand.machineId] = makeUnverified('not_connected')
      continue
    }
    if (cand.localPort === null) {
      out[cand.machineId] = makeUnverified('config_only')
      continue
    }
    const pids = listenersByPort.get(cand.localPort)
    if (!pids || pids.size !== 1) {
      out[cand.machineId] = makeUnverified('no_active_socket')
      continue
    }
    const pid = [...pids][0]!
    candidatePidByMachine.set(cand.machineId, pid)
    candidatesPerPid.set(pid, (candidatesPerPid.get(pid) ?? 0) + 1)
  }

  const matchedSocketByMachine = new Map<string, TcpEstablishedRecord>()
  const socketClaimCount = new Map<string, number>()

  for (const cand of input.candidates) {
    const pid = candidatePidByMachine.get(cand.machineId)
    if (pid === undefined) {
      continue
    }
    const socks = establishedByPid.get(pid) ?? []
    if (socks.length === 0) {
      out[cand.machineId] = makeUnverified('no_active_socket')
      continue
    }

    const sharedPidCount = candidatesPerPid.get(pid) ?? 0
    let chosen: TcpEstablishedRecord | null = null

    if (sharedPidCount === 1 && socks.length === 1) {
      // Dedicated single-tunnel process with exactly one non-loopback established socket
      chosen = socks[0]!
    } else {
      // Shared process (e.g. Orca) or multiple sockets: require unambiguous exact IP correlation
      const sshCfg = cand.sshAlias ? input.sshConfigByAlias[cand.sshAlias] : undefined
      const cfgIp =
        sshCfg && !sshCfg.hasProxy && sshCfg.hostname && net.isIP(sshCfg.hostname) !== 0
          ? sshCfg.hostname.toLowerCase()
          : null
      const cfgPort = sshCfg && !sshCfg.hasProxy ? sshCfg.port : null

      const cfgMatches =
        cfgIp !== null
          ? socks.filter(
              (s) =>
                s.remoteIp === cfgIp && (cfgPort === null ? s.remotePort === 22 : s.remotePort === cfgPort)
            )
          : []

      const knownIpSet = new Set(
        (cand.remoteKnownIps ?? [])
          .map((ip) => ip.trim().toLowerCase())
          .filter((ip) => net.isIP(ip) !== 0 && !isLoopbackIp(ip))
      )
      const remoteIpMatches =
        knownIpSet.size > 0
          ? socks.filter(
              (s) =>
                knownIpSet.has(s.remoteIp) &&
                (cfgPort !== null ? s.remotePort === cfgPort : s.remotePort === 22)
            )
          : []

      const cfgUnique = cfgMatches.length === 1 ? cfgMatches[0]! : null
      const remoteUnique = remoteIpMatches.length === 1 ? remoteIpMatches[0]! : null

      if (cfgMatches.length > 1 || remoteIpMatches.length > 1) {
        out[cand.machineId] = makeUnverified('ambiguous_shared_process')
        continue
      }
      if (cfgUnique && remoteUnique) {
        if (
          cfgUnique.remoteIp !== remoteUnique.remoteIp ||
          cfgUnique.remotePort !== remoteUnique.remotePort
        ) {
          out[cand.machineId] = makeUnverified('ambiguous_shared_process')
          continue
        }
        chosen = cfgUnique
      } else if (remoteUnique) {
        chosen = remoteUnique
      } else if (cfgUnique) {
        chosen = cfgUnique
      } else {
        out[cand.machineId] = makeUnverified('ambiguous_shared_process')
        continue
      }
    }

    const sockKey = `${chosen.pid}:${chosen.localIp}:${chosen.localPort}->${chosen.remoteIp}:${chosen.remotePort}`
    matchedSocketByMachine.set(cand.machineId, chosen)
    socketClaimCount.set(sockKey, (socketClaimCount.get(sockKey) ?? 0) + 1)
  }

  const tsStatus = input.tailscaleStatus
  const tsSelfIps = new Set(
    (tsStatus?.available && !tsStatus.disabled ? tsStatus.selfIps : []).map((ip) =>
      ip.trim().toLowerCase()
    )
  )

  for (const [machineId, sock] of matchedSocketByMachine) {
    const sockKey = `${sock.pid}:${sock.localIp}:${sock.localPort}->${sock.remoteIp}:${sock.remotePort}`
    if ((socketClaimCount.get(sockKey) ?? 0) > 1) {
      out[machineId] = makeUnverified('ambiguous_shared_process')
      continue
    }

    // 1. Tailscale verification: requires available tailscale status + exact local self IP + exact peer IP
    if (tsStatus && tsStatus.available && !tsStatus.disabled && tsSelfIps.has(sock.localIp)) {
      const matchedPeer = tsStatus.peers.find((peer) =>
        peer.tailscaleIps.some((ip) => ip.trim().toLowerCase() === sock.remoteIp)
      )
      if (matchedPeer) {
        if (matchedPeer.active && matchedPeer.curAddr) {
          out[machineId] = {
            transport: 'tailscale-udp',
            verified: true,
            localIp: sock.localIp,
            peerIp: sock.remoteIp,
            peerPort: sock.remotePort,
            routeInterface: null,
            tailscalePeerIp: sock.remoteIp,
            derpRegion: null,
            reason: null
          }
          continue
        }
        if (matchedPeer.active && !matchedPeer.curAddr && matchedPeer.relay) {
          out[machineId] = {
            transport: 'tailscale-derp',
            verified: true,
            localIp: sock.localIp,
            peerIp: sock.remoteIp,
            peerPort: sock.remotePort,
            routeInterface: null,
            tailscalePeerIp: sock.remoteIp,
            derpRegion: matchedPeer.relay,
            reason: null
          }
          continue
        }
        if (matchedPeer.online) {
          out[machineId] = {
            transport: 'tailscale-other',
            verified: true,
            localIp: sock.localIp,
            peerIp: sock.remoteIp,
            peerPort: sock.remotePort,
            routeInterface: null,
            tailscalePeerIp: sock.remoteIp,
            derpRegion: matchedPeer.relay || null,
            reason: null
          }
          continue
        }
        out[machineId] = makeUnverified('tailscale_peer_inactive', {
          localIp: sock.localIp,
          peerIp: sock.remoteIp,
          peerPort: sock.remotePort
        })
        continue
      }
    }

    // 2. 100.64/10 CGNAT IP without confirmed Tailscale match MUST stay unverified
    if (isCgnatIpv4(sock.remoteIp)) {
      out[machineId] = makeUnverified('unmatched_cgnat', {
        localIp: sock.localIp,
        peerIp: sock.remoteIp,
        peerPort: sock.remotePort
      })
      continue
    }

    // 3. Direct LAN verification: private LAN IPv4 + direct on-link non-tunnel route + matching local LAN interface IP
    if (isPrivateLanIpv4(sock.remoteIp)) {
      const route = input.routesByIp[sock.remoteIp]
      const matchingLocalLan =
        route &&
        route.interfaceName &&
        isDirectLanInterfaceName(route.interfaceName) &&
        !route.hasGateway &&
        route.isDirectLink &&
        input.localNetwork.lanIpv4.some(
          (item) =>
            item.interfaceName === route.interfaceName &&
            item.address.trim().toLowerCase() === sock.localIp
        )

      if (matchingLocalLan && route?.interfaceName) {
        out[machineId] = {
          transport: 'lan-direct',
          verified: true,
          localIp: sock.localIp,
          peerIp: sock.remoteIp,
          peerPort: sock.remotePort,
          routeInterface: route.interfaceName,
          tailscalePeerIp: null,
          derpRegion: null,
          reason: null
        }
        continue
      }

      out[machineId] = makeUnverified('non_direct_route', {
        localIp: sock.localIp,
        peerIp: sock.remoteIp,
        peerPort: sock.remotePort,
        routeInterface: route?.interfaceName ?? null
      })
      continue
    }

    out[machineId] = makeUnverified('non_lan_non_tailscale', {
      localIp: sock.localIp,
      peerIp: sock.remoteIp,
      peerPort: sock.remotePort
    })
  }

  return out
}

function resolveCommandPath(candidates: readonly string[]): string {
  for (const c of candidates) {
    if (c.startsWith('/') && existsSync(c)) {
      return c
    }
  }
  return candidates[0]!
}

async function execReadOnlyText(
  command: string,
  args: readonly string[],
  timeoutMs = 1500
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(command, [...args], {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      windowsHide: true
    })
    return stdout
  } catch {
    return null
  }
}

export type SshTunnelInspector = (input: {
  candidates: readonly SshTunnelCandidate[]
  localNetwork: LocalNetworkSnapshot
  tailscaleStatus: TailscaleStatusSnapshot | null
}) => Promise<Record<string, ObservedSshTunnelEvidence>>

/**
 * Minimal read-only local SSH tunnel socket & route inspector (macOS & Linux).
 * Never contacts remote hosts, never modifies network/SSH config, and falls back to unverified.
 */
export async function inspectLocalSshTunnels(input: {
  candidates: readonly SshTunnelCandidate[]
  localNetwork: LocalNetworkSnapshot
  tailscaleStatus: TailscaleStatusSnapshot | null
}): Promise<Record<string, ObservedSshTunnelEvidence>> {
  const activeCandidates = input.candidates.filter(
    (c) => c.connected !== false && c.localPort !== null
  )
  if (activeCandidates.length === 0 || process.platform === 'win32') {
    return correlateSshTunnels({
      candidates: input.candidates,
      listeners: [],
      established: [],
      sshConfigByAlias: {},
      localNetwork: input.localNetwork,
      tailscaleStatus: input.tailscaleStatus,
      routesByIp: {}
    })
  }

  const lsofBin = resolveCommandPath(['lsof', '/usr/sbin/lsof', '/usr/bin/lsof'])
  const portArgs = activeCandidates.map((c) => `-iTCP:${c.localPort}`)
  const listenOut = await execReadOnlyText(lsofBin, ['-nP', ...portArgs, '-sTCP:LISTEN'], 1500)
  const { listeners } = listenOut ? parseLsofTcpOutput(listenOut) : { listeners: [] }

  const uniquePids = [...new Set(listeners.map((l) => l.pid))]
  let established: TcpEstablishedRecord[] = []
  if (uniquePids.length > 0) {
    const pidArg = uniquePids.join(',')
    const estOut = await execReadOnlyText(
      lsofBin,
      ['-nP', '-iTCP', '-sTCP:ESTABLISHED', '-a', '-p', pidArg],
      1500
    )
    if (estOut) {
      established = parseLsofTcpOutput(estOut).established
    }
  }

  // Resolve read-only SSH config (`ssh -G <alias>`) ONLY when multiple sockets share a PID
  const sshConfigByAlias: Record<string, SshResolvedConfig> = {}
  const sshBin = resolveCommandPath(['ssh', '/usr/bin/ssh'])
  const uniqueAliases = [
    ...new Set(
      activeCandidates
        .map((c) => c.sshAlias)
        .filter((a): a is string => Boolean(a && /^[A-Za-z0-9._-]+$/.test(a)))
    )
  ]
  await Promise.all(
    uniqueAliases.map(async (alias) => {
      const out = await execReadOnlyText(sshBin, ['-G', alias], 1500)
      if (out) {
        sshConfigByAlias[alias] = parseSshGOutput(out)
      }
    })
  )

  // Check local OS route ONLY for candidate private LAN IPv4 addresses observed on established sockets
  const routesByIp: Record<string, RouteInspectionResult> = {}
  const candidatePrivateIps = [
    ...new Set(established.map((s) => s.remoteIp).filter((ip) => isPrivateLanIpv4(ip)))
  ]
  if (candidatePrivateIps.length > 0) {
    if (process.platform === 'darwin') {
      const routeBin = resolveCommandPath(['/sbin/route', 'route'])
      await Promise.all(
        candidatePrivateIps.map(async (ip) => {
          const out = await execReadOnlyText(routeBin, ['-n', 'get', ip], 1500)
          if (out) {
            routesByIp[ip] = parseMacOsRouteGet(out)
          }
        })
      )
    } else if (process.platform === 'linux') {
      const ipBin = resolveCommandPath(['/sbin/ip', '/usr/sbin/ip', 'ip'])
      await Promise.all(
        candidatePrivateIps.map(async (ip) => {
          const out = await execReadOnlyText(ipBin, ['-4', 'route', 'get', ip], 1500)
          if (out) {
            routesByIp[ip] = parseLinuxRouteGet(out)
          }
        })
      )
    }
  }

  return correlateSshTunnels({
    candidates: input.candidates,
    listeners,
    established,
    sshConfigByAlias,
    localNetwork: input.localNetwork,
    tailscaleStatus: input.tailscaleStatus,
    routesByIp
  })
}
