import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { OrcaWorkerApi } from 'orca/worker'
import type {
  CliSourceStatus,
  HostDiscoveryDiagnostics,
  LinkedSshTargetInfo,
  LocalNetworkSnapshot,
  MachineIconKind,
  MachineInfo,
  MachineKind,
  ObservedSshTunnelEvidence
} from '../shared/types'
import {
  buildConnectionEvidence,
  type TailscalePeerRecord,
  type TailscaleStatusSnapshot
} from './connection-path.ts'
import { readLocalNetworkSnapshot } from './network-interfaces.ts'
import {
  extractLoopbackLocalPort,
  inspectLocalSshTunnels,
  type SshTunnelCandidate,
  type SshTunnelInspector
} from './ssh-tunnel-evidence.ts'

const execFileAsync = promisify(execFile)

export type OrcaEnvironmentRecord = {
  id: string
  name: string
  endpoint: string | null
  connectionDependency: string | null
  linkedSshTargetId: string | null
  platform: string | null
  connected: boolean | null
  lastSeenAt: number | null
}

export type OrcaSshHostRecord = {
  id: string
  label: string
  connected: boolean | null
  lastSeenAt: number | null
}

export type CliReadResult<T> = {
  status: CliSourceStatus
  data: T
}

export type HostCliReader = {
  readonly orcaCliCommand: string
  readEnvironments(): Promise<CliReadResult<OrcaEnvironmentRecord[]>>
  readSshHosts(): Promise<CliReadResult<OrcaSshHostRecord[]>>
  readTailscaleStatus(enabled: boolean): Promise<CliReadResult<TailscaleStatusSnapshot | null>>
}

export type HostWorkspaceSummary = {
  hostId: string | null
  projectName?: string | null
}

export type HostDiscoveryResult = {
  machines: MachineInfo[]
  diagnostics: HostDiscoveryDiagnostics
  tailscaleSelfIps: string[]
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function asBool(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

function asTimestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function unwrapCliEnvelope(raw: unknown): unknown {
  const root = asRecord(raw)
  if (!root) {
    return raw
  }
  if ('ok' in root && root.ok === false) {
    return null
  }
  if ('result' in root && root.result !== undefined) {
    return root.result
  }
  return root
}

function isWindowsPlatform(platform: string | null | undefined): boolean {
  if (!platform) {
    return false
  }
  const lower = platform.trim().toLowerCase()
  return lower === 'win32' || lower === 'windows'
}

function normalizeRawSshId(id: string): string {
  return id.startsWith('ssh:') ? id.slice(4) : id
}

function pickMachineIcon(
  kind: MachineKind,
  label: string,
  platform: string | null
): MachineIconKind {
  if (kind === 'local') {
    if (platform === 'darwin' || /mac/i.test(label)) {
      return 'mac'
    }
    return 'desk'
  }
  if (/mini|studio|desktop|workstation|imac/i.test(label)) {
    return 'desk'
  }
  if (/build|box|vm|container|docker|wsl/i.test(label)) {
    return 'box'
  }
  return 'server'
}

function resolvePreferredEndpoint(obj: Record<string, unknown>): string | null {
  const endpoints = Array.isArray(obj.endpoints) ? obj.endpoints : null
  const preferredId = asString(obj.preferredEndpointId)
  if (endpoints && endpoints.length > 0) {
    if (preferredId) {
      for (const entry of endpoints) {
        const ep = asRecord(entry)
        if (ep && asString(ep.id) === preferredId) {
          const url = asString(ep.endpoint) ?? asString(ep.url)
          if (url) {
            return url
          }
        }
      }
    }
    for (const entry of endpoints) {
      const ep = asRecord(entry)
      const url = ep ? (asString(ep.endpoint) ?? asString(ep.url)) : null
      if (url) {
        return url
      }
    }
  }
  return asString(obj.endpoint) ?? asString(obj.url) ?? asString(obj.wsUrl) ?? asString(obj.address)
}

/** Parses real `orca environment list --json` output, extracting `orcadDeployment.sshTargetId` / `sshAccess.sshTargetId`. */
export function parseEnvironmentsJson(raw: unknown): OrcaEnvironmentRecord[] {
  const payload = unwrapCliEnvelope(raw)
  if (!payload) {
    return []
  }
  const root = asRecord(payload)
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(root?.environments)
      ? root.environments
      : Array.isArray(root?.items)
        ? root.items
        : []

  const results: OrcaEnvironmentRecord[] = []
  for (const item of list) {
    const obj = asRecord(item)
    if (!obj) {
      continue
    }
    const id = asString(obj.id) ?? asString(obj.environmentId)
    if (!id) {
      continue
    }
    const name = asString(obj.name) ?? asString(obj.label) ?? id
    const endpoint = resolvePreferredEndpoint(obj)
    const connectionDependency = asString(obj.connectionDependency)
    const orcadDeployment = asRecord(obj.orcadDeployment)
    const sshAccess = asRecord(obj.sshAccess)
    const rawLinkedSshId =
      asString(orcadDeployment?.sshTargetId) ?? asString(sshAccess?.sshTargetId)
    const linkedSshTargetId = rawLinkedSshId ? normalizeRawSshId(rawLinkedSshId) : null
    const platform = asString(obj.hostPlatform) ?? asString(obj.platform) ?? asString(obj.os)
    const status = asString(obj.status)?.toLowerCase()
    const connected =
      asBool(obj.connected) ??
      (status === 'online' || status === 'connected'
        ? true
        : status === 'offline' || status === 'disconnected'
          ? false
          : null)
    const lastSeenAt = asTimestamp(obj.lastUsedAt ?? obj.lastSeenAt)
    results.push({
      id,
      name,
      endpoint,
      connectionDependency,
      linkedSshTargetId,
      platform,
      connected,
      lastSeenAt
    })
  }
  return results
}

/** Parses real `orca host list --json` output, strictly filtering to SSH entries (`kind === 'ssh'`). */
export function parseSshHostsJson(raw: unknown): OrcaSshHostRecord[] {
  const payload = unwrapCliEnvelope(raw)
  if (!payload) {
    return []
  }
  const root = asRecord(payload)
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(root?.hosts)
      ? root.hosts
      : Array.isArray(root?.targets)
        ? root.targets
        : []

  const results: OrcaSshHostRecord[] = []
  for (const item of list) {
    const obj = asRecord(item)
    if (!obj) {
      continue
    }
    const kind = asString(obj.kind)?.toLowerCase()
    if (kind !== null && kind !== 'ssh') {
      continue
    }
    const id = asString(obj.id) ?? asString(obj.targetId)
    if (!id || id === 'local') {
      continue
    }
    const label = asString(obj.label) ?? asString(obj.name) ?? id
    const state =
      asString(obj.connectionStatus)?.toLowerCase() ??
      asString(obj.state)?.toLowerCase() ??
      asString(obj.status)?.toLowerCase()
    const connected =
      asBool(obj.connected) ??
      (state === 'connected' || state === 'online'
        ? true
        : state === 'disconnected' || state === 'offline'
          ? false
          : null)
    const lastSeenAt = asTimestamp(obj.lastSeenAt ?? obj.lastConnectedAt)
    results.push({ id: normalizeRawSshId(id), label, connected, lastSeenAt })
  }
  return results
}

export function parseTailscaleStatusJson(raw: unknown): TailscaleStatusSnapshot | null {
  const root = asRecord(raw)
  if (!root) {
    return null
  }
  const selfObj = asRecord(root.Self)
  const selfIps = Array.isArray(selfObj?.TailscaleIPs)
    ? selfObj.TailscaleIPs.filter((ip): ip is string => typeof ip === 'string')
    : []

  const peerMap = asRecord(root.Peer)
  const peers: TailscalePeerRecord[] = []
  if (peerMap) {
    for (const value of Object.values(peerMap)) {
      const peer = asRecord(value)
      if (!peer) {
        continue
      }
      const hostName = asString(peer.HostName) ?? ''
      const dnsName = asString(peer.DNSName)
      const tailscaleIps = Array.isArray(peer.TailscaleIPs)
        ? peer.TailscaleIPs.filter((ip): ip is string => typeof ip === 'string')
        : []
      peers.push({
        hostName,
        dnsName,
        tailscaleIps,
        online: peer.Online === true,
        active: peer.Active === true,
        curAddr: asString(peer.CurAddr),
        relay: asString(peer.Relay)
      })
    }
  }

  return {
    available: true,
    selfIps,
    peers
  }
}

/**
 * Selects the platform-appropriate Orca CLI executable.
 * On Linux, Orca ships as `orca-ide` because `orca` is typically the GNOME screen reader.
 */
export function resolveOrcaCliCommand(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  fileExists: (path: string) => boolean = existsSync,
  userHome: string = homedir()
): string {
  const override = env.ORCA_CLI_COMMAND?.trim()
  if (override) {
    return override
  }
  if (platform === 'linux') {
    const installed = join(userHome, '.orca', 'cli', 'bin', 'orca-ide')
    return fileExists(installed) ? installed : 'orca-ide'
  }
  if (platform === 'win32') {
    const installed = join(userHome, '.orca', 'cli', 'bin', 'orca.exe')
    return fileExists(installed) ? installed : 'orca.exe'
  }
  const installed = join(userHome, '.orca', 'cli', 'bin', 'orca')
  return fileExists(installed) ? installed : 'orca'
}

async function execJsonCommand(
  command: string,
  args: string[],
  timeoutMs: number
): Promise<{ status: CliSourceStatus; payload: unknown }> {
  try {
    const { stdout } = await execFileAsync(command, args, {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
      windowsHide: true
    })
    return { status: 'ok', payload: JSON.parse(stdout) }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ENOENT') {
      return { status: 'unavailable', payload: null }
    }
    return { status: 'failed', payload: null }
  }
}

function resolveTailscaleCliCommand(
  platform: NodeJS.Platform = process.platform,
  fileExists: (path: string) => boolean = existsSync
): string {
  if (platform === 'darwin') {
    const candidates = [
      '/opt/homebrew/bin/tailscale',
      '/usr/local/bin/tailscale',
      '/Applications/Tailscale.app/Contents/MacOS/Tailscale'
    ]
    for (const c of candidates) {
      if (fileExists(c)) {
        return c
      }
    }
  }
  return 'tailscale'
}

export function createDefaultHostCliReader(): HostCliReader {
  const orcaBin = resolveOrcaCliCommand()
  const tailscaleBin = resolveTailscaleCliCommand()
  return {
    orcaCliCommand: orcaBin,
    async readEnvironments(): Promise<CliReadResult<OrcaEnvironmentRecord[]>> {
      const res = await execJsonCommand(orcaBin, ['environment', 'list', '--json'], 2500)
      if (res.status !== 'ok') {
        return { status: res.status, data: [] }
      }
      const root = asRecord(res.payload)
      if (root && root.ok === false) {
        return { status: 'failed', data: [] }
      }
      return { status: 'ok', data: parseEnvironmentsJson(res.payload) }
    },
    async readSshHosts(): Promise<CliReadResult<OrcaSshHostRecord[]>> {
      const res = await execJsonCommand(orcaBin, ['host', 'list', '--json'], 2500)
      if (res.status !== 'ok') {
        return { status: res.status, data: [] }
      }
      const root = asRecord(res.payload)
      if (root && root.ok === false) {
        return { status: 'failed', data: [] }
      }
      return { status: 'ok', data: parseSshHostsJson(res.payload) }
    },
    async readTailscaleStatus(
      enabled: boolean
    ): Promise<CliReadResult<TailscaleStatusSnapshot | null>> {
      if (!enabled) {
        return {
          status: 'disabled',
          data: { available: false, disabled: true, selfIps: [], peers: [] }
        }
      }
      const res = await execJsonCommand(tailscaleBin, ['status', '--json'], 2000)
      if (res.status !== 'ok') {
        return { status: res.status, data: null }
      }
      return { status: 'ok', data: parseTailscaleStatusJson(res.payload) }
    }
  }
}

export type DiscoverHostsInput = {
  localLabel?: string
  localPlatform?: string
  hostApiWorkspaces: HostWorkspaceSummary[]
  environments: OrcaEnvironmentRecord[]
  sshHosts: OrcaSshHostRecord[]
  tailscaleStatus: TailscaleStatusSnapshot | null
  enabledRemoteProbeMachineIds?: readonly string[]
  sshTunnelsByMachine?: Readonly<Record<string, ObservedSshTunnelEvidence>>
}

/**
 * Pure host catalog merger:
 * - Guarantees local first and strictly non-spoofed remote capabilities.
 * - Deduplicates paired runtime + underlying SSH target ONLY on unambiguous 1-to-1
 *   `orcadDeployment.sshTargetId` / `sshAccess.sshTargetId` match (never by name or loopback IP).
 */
export function buildMachineCatalog(input: DiscoverHostsInput): MachineInfo[] {
  const workspaceCounts = new Map<string, number>()
  const hostApiIds = new Set<string>()

  for (const row of input.hostApiWorkspaces) {
    const hid = row.hostId ?? 'local'
    hostApiIds.add(hid)
    workspaceCounts.set(hid, (workspaceCounts.get(hid) ?? 0) + 1)
  }

  const localPlatform = input.localPlatform ?? process.platform
  const localLabel = input.localLabel ?? hostname()
  const localMachine: MachineInfo = {
    id: 'local',
    label: localLabel,
    kind: 'local',
    icon: pickMachineIcon('local', localLabel, localPlatform),
    hostId: 'local',
    platform: localPlatform,
    workspaceCount: workspaceCounts.get('local') ?? 0,
    connected: true,
    lastSeenAt: null,
    source: 'local',
    capability: {
      supported: true,
      code: 'local-supported'
    },
    evidence: buildConnectionEvidence({
      kind: 'local',
      label: localLabel,
      endpoint: null,
      connected: true,
      source: 'local',
      tailscaleStatus: input.tailscaleStatus
    })
  }

  // Index SSH targets by normalized raw ID and count how many environments reference each sshTargetId
  const sshByRawId = new Map<string, OrcaSshHostRecord>()
  for (const ssh of input.sshHosts) {
    sshByRawId.set(normalizeRawSshId(ssh.id), ssh)
  }
  const sshRefCount = new Map<string, number>()
  for (const env of input.environments) {
    if (env.linkedSshTargetId) {
      const key = normalizeRawSshId(env.linkedSshTargetId)
      sshRefCount.set(key, (sshRefCount.get(key) ?? 0) + 1)
    }
  }

  const mergedSshHostIds = new Set<string>()
  const enabledSet = new Set(input.enabledRemoteProbeMachineIds ?? [])
  const remoteMap = new Map<string, MachineInfo>()

  for (const env of input.environments) {
    const hostId = env.id.startsWith('runtime:') ? env.id : `runtime:${env.id}`
    const rawLinked = env.linkedSshTargetId ? normalizeRawSshId(env.linkedSshTargetId) : null
    // Merge ONLY when exactly one environment claims this sshTargetId and the SSH record exists
    const canMergeSsh = rawLinked !== null && sshRefCount.get(rawLinked) === 1
    const matchedSsh = canMergeSsh ? (sshByRawId.get(rawLinked) ?? null) : null
    const linkedSshHostId = canMergeSsh && rawLinked ? `ssh:${rawLinked}` : null

    let linkedSshTarget: LinkedSshTargetInfo | null = null
    if (matchedSsh && linkedSshHostId) {
      mergedSshHostIds.add(linkedSshHostId)
      linkedSshTarget = {
        id: matchedSsh.id,
        hostId: linkedSshHostId,
        label: matchedSsh.label,
        connected: matchedSsh.connected,
        lastSeenAt: matchedSsh.lastSeenAt
      }
    } else if (canMergeSsh && linkedSshHostId && hostApiIds.has(linkedSshHostId)) {
      mergedSshHostIds.add(linkedSshHostId)
      linkedSshTarget = {
        id: rawLinked,
        hostId: linkedSshHostId,
        label: env.name,
        connected: null,
        lastSeenAt: null
      }
    }

    const fromBoth =
      hostApiIds.has(hostId) || (linkedSshHostId !== null && hostApiIds.has(linkedSshHostId))
    const combinedWorkspaceCount =
      (workspaceCounts.get(hostId) ?? 0) +
      (linkedSshHostId ? (workspaceCounts.get(linkedSshHostId) ?? 0) : 0)

    // Paired runtime has its own connection state; an idle SSH link must never block it
    const connected = env.connected
    const windowsUnsupported = isWindowsPlatform(env.platform)
    const remoteEnabled = !windowsUnsupported && connected !== false && enabledSet.has(hostId)
    const evidence = buildConnectionEvidence({
      kind: 'paired-runtime',
      label: env.name,
      endpoint: env.endpoint,
      connectionDependency: env.connectionDependency,
      connected,
      remoteProbeEnabled: remoteEnabled,
      windowsUnsupported,
      source: 'orca-cli',
      tailscaleStatus: input.tailscaleStatus,
      sshTunnel: input.sshTunnelsByMachine?.[hostId] ?? null
    })

    remoteMap.set(hostId, {
      id: hostId,
      label: env.name,
      kind: 'paired-runtime',
      icon: pickMachineIcon('paired-runtime', env.name, env.platform),
      hostId,
      platform: env.platform,
      workspaceCount: combinedWorkspaceCount,
      connected,
      lastSeenAt: env.lastSeenAt ?? matchedSsh?.lastSeenAt ?? null,
      source: fromBoth ? 'combined' : 'orca-cli',
      linkedSshTarget,
      capability: {
        supported: remoteEnabled,
        canOptInRemote: !windowsUnsupported && connected !== false,
        code:
          connected === false
            ? 'remote-not-connected'
            : windowsUnsupported
              ? 'remote-windows-unsupported'
              : remoteEnabled
                ? 'paired-remote-enabled'
                : 'paired-remote-opt-in'
      },
      evidence
    })
  }

  for (const ssh of input.sshHosts) {
    const rawId = normalizeRawSshId(ssh.id)
    const hostId = `ssh:${rawId}`
    if (mergedSshHostIds.has(hostId)) {
      continue
    }
    const fromBoth = hostApiIds.has(hostId)
    const connected = ssh.connected
    const evidence = buildConnectionEvidence({
      kind: 'ssh',
      label: ssh.label,
      endpoint: null,
      connected,
      source: 'orca-cli',
      tailscaleStatus: input.tailscaleStatus
    })
    remoteMap.set(hostId, {
      id: hostId,
      label: ssh.label,
      kind: 'ssh',
      icon: pickMachineIcon('ssh', ssh.label, null),
      hostId,
      platform: null,
      workspaceCount: workspaceCounts.get(hostId) ?? 0,
      connected,
      lastSeenAt: ssh.lastSeenAt,
      source: fromBoth ? 'combined' : 'orca-cli',
      capability: {
        supported: false,
        code: connected === false ? 'remote-not-connected' : 'ssh-no-native-probe'
      },
      evidence
    })
  }

  // Include any unmerged remote hostIds discovered via supported Host API
  for (const hostId of hostApiIds) {
    if (hostId === 'local' || remoteMap.has(hostId) || mergedSshHostIds.has(hostId)) {
      continue
    }
    const isSsh = hostId.startsWith('ssh:')
    const kind: MachineKind = isSsh ? 'ssh' : 'paired-runtime'
    const rawName = hostId.replace(/^(?:ssh|runtime):/, '')
    const remoteEnabled = !isSsh && enabledSet.has(hostId)
    const evidence = buildConnectionEvidence({
      kind,
      label: rawName,
      endpoint: null,
      connected: null,
      remoteProbeEnabled: remoteEnabled,
      source: 'host-api',
      tailscaleStatus: input.tailscaleStatus
    })
    remoteMap.set(hostId, {
      id: hostId,
      label: rawName,
      kind,
      icon: pickMachineIcon(kind, rawName, null),
      hostId,
      platform: null,
      workspaceCount: workspaceCounts.get(hostId) ?? 0,
      connected: null,
      lastSeenAt: null,
      source: 'host-api',
      capability: {
        supported: remoteEnabled,
        canOptInRemote: !isSsh,
        code: isSsh
          ? 'ssh-no-native-probe'
          : remoteEnabled
            ? 'paired-remote-enabled'
            : 'paired-remote-opt-in'
      },
      evidence
    })
  }

  const sortedRemotes = [...remoteMap.values()].sort((a, b) => {
    if (a.kind !== b.kind) {
      return a.kind === 'paired-runtime' ? -1 : 1
    }
    return a.label.localeCompare(b.label)
  })

  return [localMachine, ...sortedRemotes]
}

export async function discoverMachines(
  orca: Pick<OrcaWorkerApi, 'host'>,
  options?: {
    cliReader?: HostCliReader
    sshTunnelInspector?: SshTunnelInspector
    enableTailscaleStatus?: boolean
    enabledRemoteProbeMachineIds?: readonly string[]
    remoteNetworksByMachine?: Readonly<Record<string, LocalNetworkSnapshot>>
  }
): Promise<HostDiscoveryResult> {
  const cliReader = options?.cliReader ?? createDefaultHostCliReader()
  const enableTailscaleStatus = options?.enableTailscaleStatus ?? true
  const hostApiWorkspaces: HostWorkspaceSummary[] = []

  if (orca.host.has('workspace.list')) {
    try {
      const res = await orca.host.call('workspace.list', { includeStatus: false })
      for (const ws of res.workspaces) {
        hostApiWorkspaces.push({ hostId: ws.hostId, projectName: ws.project })
      }
    } catch {
      // Fall back gracefully when workspace:read is not granted or unavailable
    }
  }

  if (orca.host.has('project.list')) {
    try {
      const res = await orca.host.call('project.list')
      for (const project of res.projects) {
        if (project.hostId && !hostApiWorkspaces.some((w) => w.hostId === project.hostId)) {
          hostApiWorkspaces.push({ hostId: project.hostId, projectName: project.name })
        }
      }
    } catch {
      // Optional enrichment only
    }
  }

  const [envRes, sshRes, tsRes] = await Promise.all([
    cliReader.readEnvironments(),
    cliReader.readSshHosts(),
    cliReader.readTailscaleStatus(enableTailscaleStatus)
  ])

  const tailscaleSelfIps = tsRes.data?.available ? tsRes.data.selfIps : []

  // Collect SSH-tunnel candidates for minimal read-only local socket + route correlation
  const sshByRawId = new Map<string, OrcaSshHostRecord>()
  for (const ssh of sshRes.data) {
    sshByRawId.set(normalizeRawSshId(ssh.id), ssh)
  }
  const tunnelCandidates: SshTunnelCandidate[] = []
  for (const env of envRes.data) {
    const localPort = extractLoopbackLocalPort(env.endpoint)
    if (env.connectionDependency !== 'ssh-tunnel' && localPort === null) {
      continue
    }
    const hostId = env.id.startsWith('runtime:') ? env.id : `runtime:${env.id}`
    const rawLinked = env.linkedSshTargetId ? normalizeRawSshId(env.linkedSshTargetId) : null
    const linkedSsh = rawLinked ? sshByRawId.get(rawLinked) : undefined
    const remoteNet = options?.remoteNetworksByMachine?.[hostId]
    const remoteKnownIps = remoteNet
      ? [
          ...remoteNet.lanIpv4.map((x) => x.address),
          ...remoteNet.tailscaleIpv4.map((x) => x.address),
          ...remoteNet.tailscaleIpv6.map((x) => x.address),
          ...remoteNet.cgnatIpv4.map((x) => x.address)
        ]
      : []
    tunnelCandidates.push({
      machineId: hostId,
      localPort,
      sshAlias: linkedSsh?.label ?? env.name,
      connected: env.connected,
      remoteKnownIps
    })
  }

  let sshTunnelsByMachine: Record<string, ObservedSshTunnelEvidence> = {}
  if (tunnelCandidates.length > 0) {
    const inspector = options?.sshTunnelInspector ?? inspectLocalSshTunnels
    try {
      const localNetwork = readLocalNetworkSnapshot(tailscaleSelfIps)
      sshTunnelsByMachine = await inspector({
        candidates: tunnelCandidates,
        localNetwork,
        tailscaleStatus: tsRes.data
      })
    } catch {
      sshTunnelsByMachine = {}
    }
  }

  const machines = buildMachineCatalog({
    hostApiWorkspaces,
    environments: envRes.data,
    sshHosts: sshRes.data,
    tailscaleStatus: tsRes.data,
    enabledRemoteProbeMachineIds: options?.enabledRemoteProbeMachineIds,
    sshTunnelsByMachine
  })

  return {
    machines,
    diagnostics: {
      orcaCliCommand: cliReader.orcaCliCommand,
      environmentsStatus: envRes.status,
      sshHostsStatus: sshRes.status,
      tailscaleStatus: tsRes.status
    },
    tailscaleSelfIps
  }
}
