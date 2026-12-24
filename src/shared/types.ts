import type { ServiceTargetId, ServiceTargetMeta } from './services'

export type LanguageSetting = 'auto' | 'zh-CN' | 'en'
export type ResolvedLocale = 'zh-CN' | 'en'
export type AppearanceSetting = 'auto' | 'light' | 'dark'
export type ResolvedTheme = 'light' | 'dark'
export type AutoRefreshIntervalMinutes = 0 | 5 | 15 | 30

export type NetworkStatusKind = 'online' | 'tailscale-only' | 'offline' | 'unavailable'

export type InterfaceAddress = {
  interfaceName: string
  address: string
  family: 'IPv4' | 'IPv6'
  scope: 'lan' | 'tailscale' | 'cgnat' | 'global' | 'link-local'
}

export type LocalNetworkSnapshot = {
  status: NetworkStatusKind
  checkedAt: number
  platform: string
  activeInterfaceCount: number
  lanIpv4: InterfaceAddress[]
  tailscaleIpv4: InterfaceAddress[]
  tailscaleIpv6: InterfaceAddress[]
  cgnatIpv4: InterfaceAddress[]
  otherAddresses: InterfaceAddress[]
}

export type MachineKind = 'local' | 'paired-runtime' | 'ssh'
export type MachineIconKind = 'mac' | 'desk' | 'server' | 'box'

export type MachineProbeCapabilityCode =
  | 'local-supported'
  | 'paired-remote-opt-in'
  | 'paired-remote-enabled'
  | 'remote-windows-unsupported'
  | 'remote-no-plugin-probe'
  | 'ssh-no-native-probe'
  | 'remote-not-connected'

export type MachineProbeCapability = {
  supported: boolean
  /** True when the user may opt in to remote probing via paired Orca CLI temporary terminal. */
  canOptInRemote?: boolean
  code: MachineProbeCapabilityCode
}

export type ConfiguredPathKind =
  | 'local'
  | 'orca-relay'
  | 'lan-direct'
  | 'tailscale-direct'
  | 'cgnat-vpn'
  | 'ssh-tunnel'
  | 'ssh-target'
  | 'public-direct'
  | 'custom-host'
  | 'unknown'

export type ActiveSessionPathKind =
  | 'local'
  | 'ssh-lan'
  | 'ssh-tailscale'
  | 'not-connected'
  | 'unknown'

export type ObservedSshTransportKind =
  | 'tailscale-udp'
  | 'tailscale-derp'
  | 'tailscale-other'
  | 'lan-direct'
  | 'unverified'

export type ObservedSshTunnelEvidence = {
  transport: ObservedSshTransportKind
  verified: boolean
  localIp: string | null
  peerIp: string | null
  peerPort: number | null
  routeInterface: string | null
  tailscalePeerIp: string | null
  derpRegion: string | null
  reason: string | null
}

export type TailscalePeerPathKind =
  | 'local-active'
  | 'direct-udp'
  | 'derp-relay'
  | 'peer-inactive'
  | 'not-matched'
  | 'disabled'
  | 'unavailable'

export type SshAuthKind = 'not-applicable' | 'unknown'

export type ProbeSourceKind =
  | 'local-desktop-worker'
  | 'paired-orca-remote-terminal'
  | 'paired-remote-opt-in-disabled'
  | 'unavailable-windows-unsupported'
  | 'unavailable-remote-runtime'
  | 'unavailable-ssh-minimal-perms'
  | 'unavailable-remote-not-connected'

/** Strictly decoupled 5-part path & evidence boundaries (never conflated). */
export type ConnectionEvidence = {
  orcaConfigured: {
    kind: ConfiguredPathKind
    endpointRedacted: string | null
    source: 'host-api' | 'orca-cli' | 'local'
  }
  activeSession: {
    kind: ActiveSessionPathKind
    /** Always false for remote hosts under Host API 1.10 (no live socket/relay transport telemetry). */
    verified: boolean
  }
  tailscalePeer: {
    kind: TailscalePeerPathKind
    peerIp: string | null
    derpRegion: string | null
    curAddrPresent: boolean
  }
  sshAuth: {
    kind: SshAuthKind
  }
  sshTunnel?: ObservedSshTunnelEvidence | null
  probeSource: {
    kind: ProbeSourceKind
  }
}

export type LinkedSshTargetInfo = {
  id: string
  hostId: string
  label: string
  connected: boolean | null
  lastSeenAt: number | null
}

export type MachineInfo = {
  id: string
  label: string
  kind: MachineKind
  icon: MachineIconKind
  hostId: string
  platform: string | null
  workspaceCount: number
  /** Observed Orca connection state when reported by CLI/host; null when unknown. */
  connected: boolean | null
  lastSeenAt: number | null
  source: 'local' | 'host-api' | 'orca-cli' | 'combined'
  /** Preserved underlying SSH target merged via unambiguous 1-to-1 `orcadDeployment.sshTargetId`. */
  linkedSshTarget?: LinkedSshTargetInfo | null
  capability: MachineProbeCapability
  evidence: ConnectionEvidence
}

export type RemoteHostIdentity = {
  hostname: string
  platform: string
  arch: string
  verifiedAt: number
}

export type RemoteProbeErrorCode =
  | 'not_enabled'
  | 'unsupported_host'
  | 'disconnected'
  | 'permission_denied'
  | 'no_worktree'
  | 'missing_tool'
  | 'timeout'
  | 'cancelled'
  | 'invalid_output'
  | 'cli_unavailable'
  | 'failed'

export type RemoteProbeErrorRecord = {
  machineId: string
  code: RemoteProbeErrorCode
  checkedAt: number
  detail: string | null
}

export type RemoteCleanupWarningRecord = {
  machineId: string
  terminalTitle: string
  checkedAt: number
  detail: string
}

export type CliSourceStatus = 'ok' | 'unavailable' | 'failed' | 'disabled'

export type HostDiscoveryDiagnostics = {
  orcaCliCommand: string
  environmentsStatus: CliSourceStatus
  sshHostsStatus: CliSourceStatus
  tailscaleStatus: CliSourceStatus
}

export type EgressProviderId = 'ipinfo' | 'cloudflare-trace'

export type EgressProviderInfo = {
  readonly id: EgressProviderId
  readonly name: string
  readonly endpoint: string
  readonly providesIsp: boolean
}

export type EgressErrorCode =
  | 'disabled'
  | 'remote_unavailable'
  | 'rate_limited'
  | 'timeout'
  | 'dns'
  | 'network_unreachable'
  | 'tls'
  | 'http_error'
  | 'invalid_response'
  | 'cancelled'
  | 'other'

export type EgressLookupResult = {
  machineId: string
  providerId: EgressProviderId
  providerName: string
  providerEndpoint: string
  fallbackUsed?: boolean
  checkedAt: number
  ip: string | null
  region: string | null
  isp: string | null
  errorCode: EgressErrorCode | null
  errorDetail: string | null
}

export type ProbeErrorCategory =
  | 'timeout'
  | 'dns'
  | 'refused'
  | 'reset'
  | 'tls'
  | 'network_unreachable'
  | 'cancelled'
  | 'other'

export type ProbeSampleOutcome =
  | 'ok'
  | 'auth_response'
  | 'access_refused'
  | 'rate_limited_http'
  | 'http_error'
  | 'unreachable'

export type ProbeTimingSegments = {
  dnsMs: number
  tcpMs: number
  tlsMs: number
  ttfbMs: number
  totalMs: number
}

export type ProbeSample = {
  attempt: number
  outcome: ProbeSampleOutcome
  networkReachable: boolean
  httpStatus: number | null
  resolvedFamily: 'IPv4' | 'IPv6' | null
  segments: ProbeTimingSegments | null
  latencyMs: number | null
  errorCategory: ProbeErrorCategory | null
  errorCode: string | null
}

export type ServiceAggregateStatus =
  | 'reachable'
  | 'auth_response'
  | 'access_refused'
  | 'http_error'
  | 'degraded'
  | 'unreachable'

export type ServiceProbeResult = {
  machineId: string
  targetId: ServiceTargetId
  targetName: string
  targetHost: string
  batchId: string | null
  checkedAt: number
  directConnection: true
  resolvedFamily: 'IPv4' | 'IPv6' | null
  status: ServiceAggregateStatus
  attempts: number
  reachableCount: number
  successRate: number
  avgLatencyMs: number | null
  minLatencyMs: number | null
  maxLatencyMs: number | null
  rangeMs: number | null
  avgSegments: ProbeTimingSegments | null
  latestHttpStatus: number | null
  errorCategory: ProbeErrorCategory | null
  samples: ProbeSample[]
}

export type MonitorSettings = {
  language: LanguageSetting
  appearance: AppearanceSetting
  enablePublicEgressLookup: boolean
  enableTailscaleStatus: boolean
  enabledRemoteProbeMachineIds: string[]
  autoRefreshIntervalMinutes: AutoRefreshIntervalMinutes
  probeSampleCount: number
  probeTimeoutMs: number
}

export type CooldownSnapshot = {
  egressRetryAfterMs: number
  batchProbeRetryAfterMs: number
  byTargetRetryAfterMs: Record<string, number>
}

export type MonitorStatePayload = {
  generatedAt: number
  lastBatchId: string | null
  lastBatchCheckedAt: number | null
  staleThresholdMs: number
  egressExpiryMs: number
  machines: MachineInfo[]
  discovery: HostDiscoveryDiagnostics
  localNetwork: LocalNetworkSnapshot
  remoteNetworksByMachine: Record<string, LocalNetworkSnapshot>
  remoteIdentityByMachine: Record<string, RemoteHostIdentity>
  remoteErrorsByMachine: Record<string, RemoteProbeErrorRecord>
  remoteCleanupWarningsByMachine?: Record<string, RemoteCleanupWarningRecord>
  settings: MonitorSettings
  providers: EgressProviderInfo[]
  targets: ServiceTargetMeta[]
  egressByMachine: Record<string, EgressLookupResult>
  probesByMachine: Record<string, Record<string, ServiceProbeResult>>
  cooldowns: CooldownSnapshot
}

export type ProbeServicesInput = {
  /** 'local', 'all' (local + explicitly enabled paired hosts), or a specific enabled 'runtime:<id>'. */
  machineId: string
  targetIds?: ServiceTargetId[]
}

export type ProbeServicesOutput = {
  state: MonitorStatePayload
  results: ServiceProbeResult[]
  cancelled?: boolean
  rateLimitedRetryAfterMs?: number
  conflict?: boolean
  remoteErrors?: RemoteProbeErrorRecord[]
}

export type LookupEgressInput = {
  machineId: string
}

export type LookupEgressOutput = {
  state: MonitorStatePayload
  result: EgressLookupResult
  rateLimitedRetryAfterMs?: number
  conflict?: boolean
}

export type UpdateSettingsInput = Partial<MonitorSettings>
