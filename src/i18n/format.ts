import type {
  ConfiguredPathKind,
  ConnectionEvidence,
  EgressErrorCode,
  LanguageSetting,
  MachineInfo,
  ProbeErrorCategory,
  RemoteProbeErrorCode,
  ResolvedLocale,
  ServiceProbeResult
} from '../shared/types'
import { translate } from './locales.ts'

export function resolveLocale(
  setting: LanguageSetting,
  hostLocale?: string | null
): ResolvedLocale {
  if (setting === 'zh-CN' || setting === 'en') {
    return setting
  }
  const candidate = (hostLocale ?? '').trim()
  return /^zh(?:-|$)/i.test(candidate) ? 'zh-CN' : 'en'
}

export function formatClock(
  epochMs: number | null | undefined,
  locale: ResolvedLocale,
  referenceNowMs = Date.now()
): string {
  if (typeof epochMs !== 'number' || !Number.isFinite(epochMs)) {
    return '—'
  }
  const dt = new Date(epochMs)
  const ref = new Date(referenceNowMs)
  const sameDay =
    dt.getFullYear() === ref.getFullYear() &&
    dt.getMonth() === ref.getMonth() &&
    dt.getDate() === ref.getDate()

  const localeTag = locale === 'zh-CN' ? 'zh-CN' : 'en-US'
  if (sameDay) {
    return new Intl.DateTimeFormat(localeTag, {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    }).format(dt)
  }
  return new Intl.DateTimeFormat(localeTag, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(dt)
}

export function isProbeStale(
  probe: ServiceProbeResult | undefined,
  nowMs: number,
  staleThresholdMs: number,
  lastBatchId: string | null
): boolean {
  if (!probe) {
    return false
  }
  if (nowMs - probe.checkedAt > staleThresholdMs) {
    return true
  }
  if (lastBatchId !== null && probe.batchId !== null && probe.batchId !== lastBatchId) {
    return true
  }
  return false
}

export function formatConfiguredPath(kind: ConfiguredPathKind, locale: ResolvedLocale): string {
  switch (kind) {
    case 'local':
      return translate(locale, 'pathLocal')
    case 'orca-relay':
      return translate(locale, 'pathOrcaRelay')
    case 'lan-direct':
      return translate(locale, 'pathLanDirect')
    case 'tailscale-direct':
      return translate(locale, 'pathTailscaleDirect')
    case 'cgnat-vpn':
      return translate(locale, 'pathCgnatVpn')
    case 'ssh-tunnel':
      return translate(locale, 'pathSshTunnel')
    case 'ssh-target':
      return translate(locale, 'pathSshTarget')
    case 'public-direct':
      return translate(locale, 'pathPublicDirect')
    case 'custom-host':
      return translate(locale, 'pathCustomHost')
    default:
      return translate(locale, 'pathUnknown')
  }
}

export function formatActiveSession(evidence: ConnectionEvidence, locale: ResolvedLocale): string {
  switch (evidence.activeSession.kind) {
    case 'local':
      return translate(locale, 'sessionLocal')
    case 'not-connected':
      return translate(locale, 'sessionNotConnected')
    default:
      return translate(locale, 'sessionUnknown')
  }
}

export function formatTailscalePeer(evidence: ConnectionEvidence, locale: ResolvedLocale): string {
  const ts = evidence.tailscalePeer
  switch (ts.kind) {
    case 'local-active':
      return translate(locale, 'tsLocalActive', ts.peerIp ?? '—')
    case 'direct-udp':
      return translate(locale, 'tsDirectUdp', ts.peerIp ?? '—')
    case 'derp-relay':
      return translate(locale, 'tsDerpRelay', ts.derpRegion ?? ts.peerIp ?? 'DERP')
    case 'peer-inactive':
      return translate(locale, 'tsPeerInactive', ts.peerIp ?? '—')
    case 'not-matched':
      return translate(locale, 'tsNotMatched')
    case 'disabled':
      return translate(locale, 'tsDisabled')
    default:
      return translate(locale, 'tsUnavailable')
  }
}

export function formatSshAuth(evidence: ConnectionEvidence, locale: ResolvedLocale): string {
  return evidence.sshAuth.kind === 'not-applicable'
    ? translate(locale, 'sshAuthNa')
    : translate(locale, 'sshAuthUnknown')
}

export function formatProbeSource(evidence: ConnectionEvidence, locale: ResolvedLocale): string {
  switch (evidence.probeSource.kind) {
    case 'local-desktop-worker':
      return translate(locale, 'probeSourceLocal')
    case 'paired-orca-remote-terminal':
      return translate(locale, 'probeSourcePairedRemote')
    case 'paired-remote-opt-in-disabled':
      return translate(locale, 'probeSourcePairedOptInOff')
    case 'unavailable-windows-unsupported':
      return translate(locale, 'probeSourceWindowsUnsupported')
    case 'unavailable-remote-runtime':
      return translate(locale, 'probeSourceRemoteRuntime')
    case 'unavailable-ssh-minimal-perms':
      return translate(locale, 'probeSourceSsh')
    default:
      return translate(locale, 'probeSourceNotConnected')
  }
}

export function formatRemoteProbeError(code: RemoteProbeErrorCode, locale: ResolvedLocale): string {
  switch (code) {
    case 'not_enabled':
      return translate(locale, 'remoteErrNotEnabled')
    case 'unsupported_host':
      return translate(locale, 'remoteErrUnsupported')
    case 'disconnected':
      return translate(locale, 'remoteErrDisconnected')
    case 'permission_denied':
      return translate(locale, 'remoteErrPermission')
    case 'no_worktree':
      return translate(locale, 'remoteErrNoWorktree')
    case 'missing_tool':
      return translate(locale, 'remoteErrMissingTool')
    case 'timeout':
      return translate(locale, 'remoteErrTimeout')
    case 'cancelled':
      return translate(locale, 'remoteErrCancelled')
    case 'invalid_output':
      return translate(locale, 'remoteErrInvalidOutput')
    case 'cli_unavailable':
      return translate(locale, 'remoteErrCliUnavailable')
    default:
      return translate(locale, 'remoteErrFailed')
  }
}

export function formatProbeErrorCategory(
  category: ProbeErrorCategory | null,
  locale: ResolvedLocale
): string {
  switch (category) {
    case 'timeout':
      return translate(locale, 'errTimeout')
    case 'dns':
      return translate(locale, 'errDns')
    case 'refused':
      return translate(locale, 'errRefused')
    case 'reset':
      return translate(locale, 'errReset')
    case 'tls':
      return translate(locale, 'errTls')
    case 'network_unreachable':
      return translate(locale, 'errNetworkUnreachable')
    case 'cancelled':
      return translate(locale, 'errCancelled')
    default:
      return translate(locale, 'errOther')
  }
}

export function formatEgressError(
  code: EgressErrorCode | null,
  detail: string | null,
  locale: ResolvedLocale
): string {
  if (!code) {
    return ''
  }
  switch (code) {
    case 'disabled':
      return translate(locale, 'egressErrDisabled')
    case 'remote_unavailable':
      return translate(locale, 'egressErrRemote')
    case 'rate_limited':
      return translate(locale, 'egressErrRateLimited')
    default:
      return translate(locale, 'egressErrFailed', detail ?? code)
  }
}

export function formatRelativeUpdateTime(
  epochMs: number | null | undefined,
  locale: ResolvedLocale,
  referenceNowMs = Date.now()
): string {
  if (typeof epochMs !== 'number' || !Number.isFinite(epochMs)) {
    return translate(locale, 'neverChecked')
  }
  const diffSec = Math.max(0, Math.floor((referenceNowMs - epochMs) / 1000))
  if (diffSec < 60) {
    return translate(locale, 'updatedJustNow')
  }
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) {
    return translate(locale, 'updatedMinutesAgo', diffMin)
  }
  const diffHours = Math.floor(diffMin / 60)
  if (diffHours < 24) {
    return translate(locale, 'updatedHoursAgo', diffHours)
  }
  const diffDays = Math.floor(diffHours / 24)
  return translate(locale, 'updatedDaysAgo', diffDays)
}

export function formatShortConnectionLabel(machine: MachineInfo, locale: ResolvedLocale): string {
  if (machine.connected === false) {
    return translate(locale, 'notConnectedTag')
  }
  if (machine.kind === 'local') {
    return translate(locale, 'connShortLocal')
  }
  const configured = machine.evidence.orcaConfigured.kind
  if (configured === 'orca-relay') {
    return translate(locale, 'connShortRelay')
  }
  if (configured === 'ssh-tunnel' || configured === 'ssh-target' || machine.kind === 'ssh') {
    const tunnel = machine.evidence.sshTunnel
    if (tunnel?.verified) {
      if (tunnel.transport === 'lan-direct') {
        return translate(locale, 'connShortSshLan')
      }
      if (
        tunnel.transport === 'tailscale-udp' ||
        tunnel.transport === 'tailscale-derp' ||
        tunnel.transport === 'tailscale-other'
      ) {
        return translate(locale, 'connShortSshTailscale')
      }
    }
    return translate(locale, 'connShortSsh')
  }
  if (configured === 'lan-direct') {
    return translate(locale, 'connShortLan')
  }
  if (configured === 'tailscale-direct') {
    return translate(locale, 'connShortTailscale')
  }
  if (configured === 'cgnat-vpn') {
    return translate(locale, 'connShortVpn')
  }
  if (configured === 'public-direct' || configured === 'custom-host') {
    return translate(locale, 'connShortDirect')
  }
  return translate(locale, 'unknown')
}

export function formatObservedPathDetail(
  evidence: ConnectionEvidence,
  locale: ResolvedLocale
): string {
  if (evidence.activeSession.kind === 'local') {
    return translate(locale, 'techObservedLocal')
  }
  if (evidence.activeSession.kind === 'not-connected') {
    return translate(locale, 'techObservedNotConnected')
  }
  const tunnel = evidence.sshTunnel
  if (tunnel?.verified && tunnel.localIp && tunnel.peerIp && tunnel.peerPort !== null) {
    if (tunnel.transport === 'lan-direct' && tunnel.routeInterface) {
      return translate(
        locale,
        'techObservedSshLan',
        tunnel.localIp,
        tunnel.peerIp,
        tunnel.peerPort,
        tunnel.routeInterface
      )
    }
    if (tunnel.transport === 'tailscale-udp') {
      return translate(
        locale,
        'techObservedSshTsUdp',
        tunnel.localIp,
        tunnel.peerIp,
        tunnel.peerPort
      )
    }
    if (tunnel.transport === 'tailscale-derp') {
      return translate(
        locale,
        'techObservedSshTsDerp',
        tunnel.localIp,
        tunnel.peerIp,
        tunnel.peerPort,
        tunnel.derpRegion ?? 'DERP'
      )
    }
    if (tunnel.transport === 'tailscale-other') {
      return translate(
        locale,
        'techObservedSshTsOther',
        tunnel.localIp,
        tunnel.peerIp,
        tunnel.peerPort
      )
    }
  }
  if (tunnel && !tunnel.verified && tunnel.peerIp) {
    if (tunnel.reason === 'non_direct_route') {
      return translate(locale, 'techObservedUnverifiedRoute', tunnel.peerIp)
    }
    if (tunnel.reason === 'unmatched_cgnat') {
      return translate(locale, 'techObservedUnverifiedCgnat', tunnel.peerIp)
    }
  }
  return translate(locale, 'techObservedUnverified')
}

export function formatMachineSubtitle(
  machine: MachineInfo,
  hasStale: boolean,
  locale: ResolvedLocale
): string {
  const base = formatShortConnectionLabel(machine, locale)
  return hasStale ? `${base} · ${translate(locale, 'staleTag')}` : base
}

export function formatHttpStatusSummary(
  probe: ServiceProbeResult,
  locale: ResolvedLocale = 'en'
): string | null {
  const counts = new Map<number, number>()
  for (const sample of probe.samples) {
    if (typeof sample.httpStatus === 'number') {
      counts.set(sample.httpStatus, (counts.get(sample.httpStatus) ?? 0) + 1)
    }
  }
  if (counts.size === 0) {
    return probe.latestHttpStatus !== null ? `HTTP ${probe.latestHttpStatus}` : null
  }
  if (counts.size === 1) {
    const status = counts.keys().next().value
    return `HTTP ${status}`
  }
  if (locale === 'zh-CN') {
    return [...counts.entries()]
      .map(([status, count]) => `HTTP ${status}（${count} 次）`)
      .join('、')
  }
  return [...counts.entries()].map(([status, count]) => `HTTP ${status} (×${count})`).join(', ')
}

export function formatSampleSequence(
  probe: ServiceProbeResult,
  locale: ResolvedLocale
): string | null {
  if (!probe.samples || probe.samples.length === 0) {
    return null
  }
  return probe.samples
    .map((sample) =>
      typeof sample.httpStatus === 'number'
        ? String(sample.httpStatus)
        : formatProbeErrorCategory(sample.errorCategory, locale)
    )
    .join(' / ')
}
