import {
  formatMachineSubtitle,
  formatProbeErrorCategory,
  formatRemoteProbeError,
  isProbeStale
} from '../../i18n/format'
import { translate } from '../../i18n/locales'
import { FIXED_SERVICE_TARGETS, type ServiceTargetId } from '../../shared/services'
import type {
  MachineInfo,
  MonitorStatePayload,
  RemoteProbeErrorRecord,
  ResolvedLocale,
  ServiceProbeResult
} from '../../shared/types'
import { escapeHtml, renderDeviceIcon, renderIcon, renderServiceLogo } from '../icons'
import type { RemoteInlineError, UiState } from '../state'
import { renderHostDetailRow } from './host-detail'

export function isOptInPendingRemote(machine: MachineInfo): boolean {
  return (
    machine.kind === 'paired-runtime' &&
    machine.connected !== false &&
    !machine.capability.supported &&
    machine.capability.code === 'paired-remote-opt-in'
  )
}

export function isUnsupportedMachine(machine: MachineInfo): boolean {
  return (
    machine.connected !== false && !machine.capability.supported && !isOptInPendingRemote(machine)
  )
}

export function getUnsupportedReason(machine: MachineInfo, locale: ResolvedLocale): string {
  switch (machine.capability.code) {
    case 'remote-windows-unsupported':
      return translate(locale, 'probeWindowsUnsupportedReason')
    case 'ssh-no-native-probe':
      return translate(locale, 'probeSshReason')
    default:
      return translate(locale, 'probeRemoteRuntimeReason')
  }
}

function formatInlineErrorText(
  uiErr: RemoteInlineError | undefined,
  serverErr: RemoteProbeErrorRecord | undefined,
  locale: ResolvedLocale
): string | null {
  if (uiErr) {
    if (uiErr.stage === 'enable') {
      return translate(locale, 'remoteEnableFailedInline')
    }
    switch (uiErr.kind) {
      case 'remote_error':
        return formatRemoteProbeError(uiErr.code, locale)
      case 'rate_limited':
        return translate(locale, 'remoteRateLimitedInline', uiErr.retryAfterSec)
      case 'conflict':
        return translate(locale, 'remoteConflictInline')
      case 'cancelled':
        return translate(locale, 'remoteErrCancelled')
      default:
        return translate(locale, 'remoteProbeFailedInline')
    }
  }
  if (serverErr) {
    return formatRemoteProbeError(serverErr.code, locale)
  }
  return null
}

function formatRegionCell(machine: MachineInfo, data: MonitorStatePayload, state: UiState): string {
  const locale = state.resolvedLocale
  const egress = data.egressByMachine[machine.id]
  const isLocal = machine.kind === 'local'

  if (!isLocal && !machine.capability.supported) {
    return '<span class="dim">—</span>'
  }
  if (!data.settings.enablePublicEgressLookup) {
    return `<span class="dim">${escapeHtml(translate(locale, 'egressOffTag'))}</span>`
  }
  if (isLocal && state.busyEgress && !egress) {
    return `<span class="dim">${escapeHtml(translate(locale, 'egressLoadingTag'))}</span>`
  }
  if (!egress) {
    return `<span class="dim">${escapeHtml(translate(locale, 'uncheckedTag'))}</span>`
  }
  if (egress.errorCode) {
    return `<span class="dim">${escapeHtml(translate(locale, 'egressFailedTag'))}</span>`
  }
  const regionDisplay = egress.region ?? egress.ip ?? translate(locale, 'egressRegionUnknown')
  const shortRegion = regionDisplay.split(' · ').pop() ?? regionDisplay
  return `<span class="desktop">${escapeHtml(regionDisplay)}</span><span class="mobile">${escapeHtml(shortRegion)}</span>`
}

type InlineRowMode =
  | 'standard'
  | 'inline-opt-in'
  | 'inline-busy'
  | 'inline-error-enable'
  | 'inline-error-probe'

function resolveInlineRowMode(
  machine: MachineInfo,
  hasProbes: boolean,
  data: MonitorStatePayload,
  state: UiState,
  isBusyThisMachine: boolean
): InlineRowMode {
  const phase = state.remoteActionPhaseByMachine[machine.id]
  const uiErr = state.remoteActionErrorByMachine[machine.id]
  const serverErr = data.remoteErrorsByMachine[machine.id]

  if (isOptInPendingRemote(machine)) {
    if (phase === 'enabling' || isBusyThisMachine) {
      return 'inline-busy'
    }
    if (uiErr && uiErr.stage === 'enable') {
      return 'inline-error-enable'
    }
    return 'inline-opt-in'
  }

  if (machine.kind === 'paired-runtime' && machine.capability.supported && !hasProbes) {
    if (phase === 'enabling' || phase === 'probing' || isBusyThisMachine) {
      return 'inline-busy'
    }
    if (uiErr || serverErr) {
      return 'inline-error-probe'
    }
  }

  return 'standard'
}

function renderInlineRemoteCell(
  machine: MachineInfo,
  mode: Exclude<InlineRowMode, 'standard'>,
  data: MonitorStatePayload,
  state: UiState
): string {
  const locale = state.resolvedLocale
  const narrow = state.narrow
  const cellClass = narrow ? 'combined optin-cell' : 'cell optin-cell'
  const colspanAttr = narrow ? '' : ' colspan="4"'
  const wrapClass = narrow ? 'optin-narrow' : 'optin-inline'
  const disableOtherBusy =
    state.busyProbe ||
    (state.busyRemoteMachineId !== null && state.busyRemoteMachineId !== machine.id)
  const hintId = `optin-hint-${machine.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`
  const fullTitle = translate(locale, 'enableChecksTitle')

  if (mode === 'inline-busy') {
    const phase = state.remoteActionPhaseByMachine[machine.id]
    const statusText =
      phase === 'enabling'
        ? translate(locale, 'enablingChecksStatus')
        : narrow
          ? translate(locale, 'probingRemoteNarrowStatus')
          : translate(locale, 'probingRemoteWideStatus')
    return `
      <td class="${cellClass}"${colspanAttr} data-no-row-toggle="true" data-testid="remote-optin-cell">
        <div class="${wrapClass}">
          <span
            class="optin-progress${narrow ? ' optin-progress-narrow' : ''}"
            role="status"
            aria-live="polite"
            aria-busy="true"
            data-testid="remote-optin-progress"
          >
            ${renderIcon('again', 'spin')}
            <span>${escapeHtml(statusText)}</span>
          </span>
        </div>
      </td>
    `
  }

  if (mode === 'inline-error-enable' || mode === 'inline-error-probe') {
    const uiErr = state.remoteActionErrorByMachine[machine.id]
    const serverErr = data.remoteErrorsByMachine[machine.id]
    const errText =
      formatInlineErrorText(uiErr, serverErr, locale) ??
      translate(
        locale,
        mode === 'inline-error-enable' ? 'remoteEnableFailedInline' : 'remoteProbeFailedInline'
      )
    const retryAction =
      mode === 'inline-error-enable' ? 'enable-and-probe-remote' : 'probe-remote-host'
    return `
      <td class="${cellClass}"${colspanAttr} data-no-row-toggle="true" data-testid="remote-optin-cell">
        <div class="${wrapClass} optin-error-row" data-testid="remote-optin-error">
          <span class="optin-error${narrow ? ' optin-error-narrow' : ''}" role="alert" title="${escapeHtml(errText)}">
            ${renderIcon('warn')}
            <span>${escapeHtml(errText)}</span>
          </span>
          <button
            type="button"
            class="btn-retry-remote${narrow ? ' btn-retry-remote-narrow' : ''}"
            data-action="${retryAction}"
            data-machine-id="${escapeHtml(machine.id)}"
            ${disableOtherBusy ? 'disabled' : ''}
          >
            ${renderIcon('again')}
            <span>${escapeHtml(translate(locale, 'retryChecksBtn'))}</span>
          </button>
        </div>
      </td>
    `
  }

  const hintText = narrow
    ? translate(locale, 'enableChecksHintNarrow')
    : translate(locale, 'enableChecksHintWide')

  return `
    <td class="${cellClass}"${colspanAttr} data-no-row-toggle="true" data-testid="remote-optin-cell">
      <div class="${wrapClass}">
        <button
          type="button"
          class="btn-enable-remote${narrow ? ' btn-enable-remote-narrow' : ''}"
          data-action="enable-and-probe-remote"
          data-machine-id="${escapeHtml(machine.id)}"
          title="${escapeHtml(fullTitle)}"
          aria-describedby="${escapeHtml(hintId)}"
          ${disableOtherBusy ? 'disabled' : ''}
        >
          ${renderIcon('terminal')}
          <span>${escapeHtml(translate(locale, 'enableChecksBtn'))}</span>
        </button>
        <span
          id="${escapeHtml(hintId)}"
          class="optin-hint${narrow ? ' optin-hint-narrow' : ''}"
          title="${escapeHtml(fullTitle)}"
        >${escapeHtml(hintText)}</span>
      </div>
    </td>
  `
}

function renderWideServiceCell(
  machine: MachineInfo,
  probe: ServiceProbeResult | undefined,
  stale: boolean,
  state: UiState,
  isBusyThisMachine: boolean
): string {
  const locale = state.resolvedLocale
  if (machine.connected === false) {
    return `<span class="cell-state cell-state-offline" data-testid="cell-state-offline">${renderIcon('offline')}<span>${escapeHtml(translate(locale, 'notConnectedTag'))}</span></span>`
  }
  if (isBusyThisMachine) {
    return `<span class="dim">${escapeHtml(translate(locale, 'testing'))}</span>`
  }
  if (isUnsupportedMachine(machine)) {
    const reason = getUnsupportedReason(machine, locale)
    return `<span class="cell-state cell-state-unsupported" data-testid="cell-state-unsupported" title="${escapeHtml(reason)}">${renderIcon('unsupported')}<span>${escapeHtml(translate(locale, 'unsupportedTag'))}</span></span>`
  }
  if (!machine.capability.supported || !probe) {
    return `<span class="cell-state cell-state-untested" data-testid="cell-state-untested">${renderIcon('unknown')}<span>${escapeHtml(translate(locale, 'untestedTag'))}</span></span>`
  }
  if (probe.status === 'unreachable') {
    const errText = formatProbeErrorCategory(probe.errorCategory, locale)
    return `<span class="value warn">${renderIcon('warn')}<span>${escapeHtml(errText)}</span></span>`
  }
  if (probe.status === 'degraded') {
    const msPart =
      probe.avgLatencyMs !== null ? `${probe.avgLatencyMs} ms` : `${probe.successRate}%`
    return `<span class="value warn">${renderIcon('warn')}<span>${escapeHtml(msPart)}</span></span>`
  }
  const ms = probe.avgLatencyMs ?? 0
  const aria = translate(locale, 'successTimeAria', ms)
  const staleClass = stale ? ' value-stale' : ''
  return `<span class="value${staleClass}" aria-label="${escapeHtml(aria)}">${renderIcon('ok')}<span>${ms}</span> <small>ms</small></span>`
}

function narrowBadgeMeta(
  machine: MachineInfo,
  probe: ServiceProbeResult | undefined,
  stale: boolean,
  state: UiState,
  isBusyThisMachine: boolean
): { kind: string; symbol: string; statusText: string } {
  const locale = state.resolvedLocale
  if (machine.connected === false) {
    return { kind: 'off', symbol: '×', statusText: translate(locale, 'notConnectedTag') }
  }
  if (isBusyThisMachine) {
    return { kind: 'busy', symbol: '…', statusText: translate(locale, 'testing') }
  }
  if (isUnsupportedMachine(machine)) {
    return { kind: 'unsupported', symbol: '⊘', statusText: translate(locale, 'unsupportedTag') }
  }
  if (!machine.capability.supported || !probe) {
    return { kind: 'unknown', symbol: '–', statusText: translate(locale, 'untestedTag') }
  }
  if (probe.status === 'unreachable') {
    return {
      kind: 'error',
      symbol: '!',
      statusText: formatProbeErrorCategory(probe.errorCategory, locale)
    }
  }
  if (probe.status === 'degraded') {
    return {
      kind: 'error',
      symbol: '!',
      statusText: `${translate(locale, 'degradedShort')} (${probe.successRate}%)`
    }
  }
  if (stale) {
    return {
      kind: 'old',
      symbol: '◷',
      statusText: `${translate(locale, 'staleTag')} · ${probe.avgLatencyMs ?? '—'} ms`
    }
  }
  return {
    kind: 'yes',
    symbol: '✓',
    statusText: `${translate(locale, 'reachable')} · ${probe.avgLatencyMs ?? '—'} ms`
  }
}

function renderNarrowBadgesCell(
  machine: MachineInfo,
  probes: Record<string, ServiceProbeResult>,
  data: MonitorStatePayload,
  state: UiState,
  effectiveNow: number,
  isBusyThisMachine: boolean
): string {
  const locale = state.resolvedLocale
  if (machine.connected === false) {
    return `<td class="combined"><span class="narrow-state-chip state-offline" data-testid="narrow-state-offline">${renderIcon('offline')}<span>${escapeHtml(translate(locale, 'notConnectedTag'))}</span></span></td>`
  }
  if (isUnsupportedMachine(machine)) {
    const reason = getUnsupportedReason(machine, locale)
    return `<td class="combined"><span class="narrow-state-chip state-unsupported" data-testid="narrow-state-unsupported" title="${escapeHtml(reason)}">${renderIcon('unsupported')}<span>${escapeHtml(translate(locale, 'unsupportedTag'))}</span></span></td>`
  }

  const isOpened = state.openedMachineId === machine.id
  const badges = FIXED_SERVICE_TARGETS.map((target) => {
    const probe = probes[target.id]
    const stale = isProbeStale(probe, effectiveNow, data.staleThresholdMs, data.lastBatchId)
    const meta = narrowBadgeMeta(machine, probe, stale, state, isBusyThisMachine)
    const label = `${target.name} · ${meta.statusText}`
    return `
      <button
        type="button"
        class="badge ${meta.kind}"
        data-action="toggle-row-badge"
        data-machine-id="${escapeHtml(machine.id)}"
        data-service-id="${escapeHtml(target.id)}"
        data-tip="${escapeHtml(label)}"
        aria-label="${escapeHtml(label)}"
        aria-expanded="${isOpened ? 'true' : 'false'}"
      >
        ${renderServiceLogo(target.id)}
        <b aria-hidden="true">${escapeHtml(meta.symbol)}</b>
      </button>
    `
  }).join('')

  return `<td class="combined"><div class="badges" data-testid="narrow-badges">${badges}</div></td>`
}

export function renderComparisonTable(
  data: MonitorStatePayload,
  state: UiState,
  remainingEgressCooldownMs = 0,
  nowMs = Date.now()
): string {
  const locale = state.resolvedLocale
  const effectiveNow = Math.max(nowMs, data.generatedAt)
  const headerServiceCells = state.narrow
    ? `<th class="combined">${escapeHtml(translate(locale, 'servicesCol'))}</th>`
    : FIXED_SERVICE_TARGETS.map((target) => {
        const focused = state.focusService === target.id
        return `
          <th class="cell${focused ? ' focus' : ''}">
            <button
              type="button"
              data-action="focus-service"
              data-service-id="${escapeHtml(target.id)}"
              aria-pressed="${focused ? 'true' : 'false'}"
              aria-label="${escapeHtml(translate(locale, 'pickServiceAria', target.name))}"
            >
              ${renderServiceLogo(target.id)}
              <span>${escapeHtml(target.name)}</span>
            </button>
          </th>
        `
      }).join('')

  const bodies = data.machines
    .map((machine) => {
      const probes = data.probesByMachine[machine.id] ?? {}
      const probeList = Object.values(probes)
      const isBusyThisMachine =
        (state.busyProbe && (machine.kind === 'local' || machine.capability.supported)) ||
        state.busyRemoteMachineId === machine.id ||
        Boolean(state.remoteActionPhaseByMachine[machine.id])
      const hasStale =
        !isBusyThisMachine &&
        probeList.some((p) =>
          isProbeStale(p, effectiveNow, data.staleThresholdMs, data.lastBatchId)
        )
      const isOpened = state.openedMachineId === machine.id
      const subtitle = formatMachineSubtitle(machine, hasStale, locale)
      const rowClass = [
        'device',
        hasStale ? 'stale' : '',
        isOpened ? 'picked' : '',
        machine.connected === false ? 'row-offline' : '',
        isUnsupportedMachine(machine) ? 'row-unsupported' : ''
      ]
        .filter(Boolean)
        .join(' ')

      const inlineMode = resolveInlineRowMode(
        machine,
        probeList.length > 0,
        data,
        state,
        isBusyThisMachine
      )

      const serviceCells =
        inlineMode !== 'standard'
          ? renderInlineRemoteCell(machine, inlineMode, data, state)
          : state.narrow
            ? renderNarrowBadgesCell(machine, probes, data, state, effectiveNow, isBusyThisMachine)
            : FIXED_SERVICE_TARGETS.map((target) => {
                const probe = probes[target.id]
                const stale = isProbeStale(
                  probe,
                  effectiveNow,
                  data.staleThresholdMs,
                  data.lastBatchId
                )
                const focused = state.focusService === target.id
                return `<td class="cell${focused ? ' focus' : ''}">${renderWideServiceCell(machine, probe, stale, state, isBusyThisMachine)}</td>`
              }).join('')

      return `
        <tbody>
          <tr class="${rowClass}" data-machine-row="${escapeHtml(machine.id)}">
            <td>
              <button
                type="button"
                class="machine"
                data-action="toggle-row"
                data-machine-id="${escapeHtml(machine.id)}"
                aria-label="${escapeHtml(`${translate(locale, 'rowAria', machine.label)} · ${subtitle}`)}"
                aria-expanded="${isOpened ? 'true' : 'false'}"
              >
                ${renderIcon('right')}
                <span class="avatar">${renderDeviceIcon(machine.icon)}</span>
                <span class="machine-meta">
                  <b>${escapeHtml(machine.label)}</b>
                  <small>${escapeHtml(subtitle)}</small>
                </span>
              </button>
            </td>
            <td class="region">${formatRegionCell(machine, data, state)}</td>
            ${serviceCells}
          </tr>
          ${isOpened ? renderHostDetailRow(machine, data, state, remainingEgressCooldownMs, effectiveNow) : ''}
        </tbody>
      `
    })
    .join('')

  // Report partial or complete CLI failures accurately even when one source succeeded
  const failedSources: string[] = []
  if (data.discovery.environmentsStatus !== 'ok') {
    failedSources.push(`environments:${data.discovery.environmentsStatus}`)
  }
  if (data.discovery.sshHostsStatus !== 'ok') {
    failedSources.push(`hosts:${data.discovery.sshHostsStatus}`)
  }

  let hostHintHtml = ''
  if (failedSources.length > 0) {
    hostHintHtml = `<p class="single-host-hint" data-testid="cli-partial-hint">${escapeHtml(translate(locale, 'cliPartialHint', `${data.discovery.orcaCliCommand} · ${failedSources.join(', ')}`))}</p>`
  } else if (data.machines.length <= 1) {
    hostHintHtml = `<p class="single-host-hint">${escapeHtml(translate(locale, 'emptyMachines'))}</p>`
  }

  return `
    <table aria-label="${escapeHtml(translate(locale, 'tableAria'))}">
      <thead>
        <tr>
          <th>${escapeHtml(translate(locale, 'deviceCol'))}</th>
          <th>${escapeHtml(translate(locale, 'regionCol'))}</th>
          ${headerServiceCells}
        </tr>
      </thead>
      ${bodies}
    </table>
    ${hostHintHtml}
    <div class="legend">
      <span class="desktop">${renderIcon('ok')} ${escapeHtml(translate(locale, 'legendWide'))}</span>
      <span class="mobile legend-symbols">${escapeHtml(translate(locale, 'legendNarrowSymbols'))}</span>
      <span class="desktop">${escapeHtml(translate(locale, 'legendWideHint'))}</span>
      <span class="mobile">${escapeHtml(translate(locale, 'legendNarrowHint'))}</span>
    </div>
    <footer>${escapeHtml(translate(locale, 'footerNote'))}</footer>
  `
}

export function isValidFocusService(value: string | undefined): value is ServiceTargetId {
  return value === 'github' || value === 'openai' || value === 'anthropic' || value === 'gemini'
}
