import {
  formatClock,
  formatProbeErrorCategory,
  formatRelativeUpdateTime,
  isProbeStale
} from '../../i18n/format'
import { translate } from '../../i18n/locales'
import { FIXED_SERVICE_TARGETS, type ServiceTargetId } from '../../shared/services'
import type { MonitorStatePayload } from '../../shared/types'
import { escapeHtml, renderIcon } from '../icons'
import type { UiState } from '../state'

export type DiagnosisSummary = {
  tone: 'ok' | 'warn' | 'neutral'
  text: string
  targetMachineId: string | null
  targetServiceId: ServiceTargetId | null
}

export type RelativeUpdateDisplay = {
  text: string
  tooltip: string | null
}

export function computeBatchUpdateDisplay(
  data: MonitorStatePayload | null,
  state: UiState,
  nowMs = Date.now()
): RelativeUpdateDisplay {
  const locale = state.resolvedLocale
  if (!data || data.lastBatchCheckedAt === null) {
    return {
      text: translate(locale, 'neverChecked'),
      tooltip: null
    }
  }

  const effectiveNow = Math.max(nowMs, data.generatedAt)
  const relative = formatRelativeUpdateTime(data.lastBatchCheckedAt, locale, effectiveNow)
  const absolute = formatClock(data.lastBatchCheckedAt, locale, effectiveNow)

  let testedCount = 0
  let staleCount = 0
  for (const machine of data.machines) {
    const probes = data.probesByMachine[machine.id] ?? {}
    for (const target of FIXED_SERVICE_TARGETS) {
      const probe = probes[target.id]
      if (!probe) continue
      testedCount += 1
      if (isProbeStale(probe, effectiveNow, data.staleThresholdMs, data.lastBatchId)) {
        staleCount += 1
      }
    }
  }

  const hasPartialStale = staleCount > 0 && staleCount < testedCount
  const text = hasPartialStale
    ? `${relative}${translate(locale, 'partialStaleSuffix')}`
    : relative
  const tooltip = hasPartialStale
    ? translate(locale, 'absoluteCheckedPartialTip', absolute)
    : translate(locale, 'absoluteCheckedTip', absolute)

  return { text, tooltip }
}

export function computeDiagnosisSummary(state: UiState): DiagnosisSummary {
  const locale = state.resolvedLocale
  const data = state.data
  if (!data) {
    return {
      tone: 'neutral',
      text: translate(locale, 'summaryInitial'),
      targetMachineId: null,
      targetServiceId: null
    }
  }
  if (state.busyProbe) {
    return {
      tone: 'neutral',
      text: translate(locale, 'summaryTesting'),
      targetMachineId: 'local',
      targetServiceId: state.focusService
    }
  }
  if (data.localNetwork.status === 'offline') {
    return {
      tone: 'warn',
      text: translate(locale, 'summaryOfflineLocal'),
      targetMachineId: 'local',
      targetServiceId: state.focusService
    }
  }

  const issues: Array<{
    machineId: string
    machineLabel: string
    serviceId: ServiceTargetId
    serviceName: string
    reason: string
  }> = []
  let testedCount = 0
  const unsupportedCount = data.machines.filter((m) => !m.capability.supported).length

  for (const machine of data.machines) {
    const probes = data.probesByMachine[machine.id] ?? {}
    for (const target of FIXED_SERVICE_TARGETS) {
      const probe = probes[target.id]
      if (!probe) {
        continue
      }
      testedCount += 1
      if (probe.status === 'unreachable' || probe.status === 'degraded') {
        const reason =
          probe.status === 'unreachable'
            ? formatProbeErrorCategory(probe.errorCategory, locale)
            : translate(locale, 'degraded')
        issues.push({
          machineId: machine.id,
          machineLabel: machine.label,
          serviceId: target.id,
          serviceName: target.name,
          reason
        })
      }
    }
  }

  if (issues.length === 1) {
    const first = issues[0]!
    return {
      tone: 'warn',
      text: translate(
        locale,
        'summaryOneIssue',
        first.machineLabel,
        first.serviceName,
        first.reason
      ),
      targetMachineId: first.machineId,
      targetServiceId: first.serviceId
    }
  }

  if (issues.length > 1) {
    const first = issues[0]!
    return {
      tone: 'warn',
      text: translate(
        locale,
        'summaryMultiIssue',
        `${first.machineLabel} · ${first.serviceName}`,
        issues.length - 1,
        unsupportedCount
      ),
      targetMachineId: first.machineId,
      targetServiceId: first.serviceId
    }
  }

  if (testedCount === 0) {
    return {
      tone: 'neutral',
      text: translate(locale, 'summaryInitial'),
      targetMachineId: 'local',
      targetServiceId: state.focusService
    }
  }

  // Stale results alone do NOT trigger an orange warning banner; only real network anomalies do
  return {
    tone: 'ok',
    text: translate(locale, 'summaryAllOk'),
    targetMachineId: 'local',
    targetServiceId: state.focusService
  }
}

export function renderToolbar(
  state: UiState,
  remainingBatchCooldownMs = 0,
  nowMs = Date.now()
): { html: string; summary: DiagnosisSummary } {
  const locale = state.resolvedLocale
  const data = state.data
  const cooldownSecs = Math.ceil(Math.max(0, remainingBatchCooldownMs) / 1000)
  const disableRetest = state.busyProbe || state.busyRemoteMachineId !== null || cooldownSecs > 0
  const buttonLabel = state.busyProbe
    ? translate(locale, 'testing')
    : cooldownSecs > 0
      ? translate(locale, 'retestCooldown', cooldownSecs)
      : translate(locale, 'retestAll')

  const summary = computeDiagnosisSummary(state)
  const alertClass =
    summary.tone === 'ok' ? 'alert ok' : summary.tone === 'neutral' ? 'alert neutral' : 'alert'
  const alertIcon = state.busyProbe
    ? renderIcon('again', 'spin')
    : summary.tone === 'warn'
      ? renderIcon('warn')
      : summary.tone === 'ok'
        ? renderIcon('ok')
        : renderIcon('globe')

  const errorBannerHtml = state.errorBanner
    ? `<div class="banner-error" role="alert">${renderIcon('warn')}<span>${escapeHtml(state.errorBanner)}</span></div>`
    : ''

  const cleanupWarnings = data?.remoteCleanupWarningsByMachine
    ? Object.values(data.remoteCleanupWarningsByMachine)
    : []
  const cleanupBannerHtml = cleanupWarnings
    .map((warn) => {
      const label = data?.machines.find((m) => m.id === warn.machineId)?.label ?? warn.machineId
      return `<div class="banner-error" role="alert" data-testid="cleanup-warning-banner">${renderIcon('warn')}<span>${escapeHtml(translate(locale, 'remoteCleanupWarningBanner', label, warn.terminalTitle))}</span></div>`
    })
    .join('')

  const updateDisplay = computeBatchUpdateDisplay(data, state, nowMs)
  const tipAttrs = updateDisplay.tooltip
    ? ` tabindex="0" title="${escapeHtml(updateDisplay.tooltip)}" data-tip="${escapeHtml(updateDisplay.tooltip)}"`
    : ''

  const html = `
    <div class="between toolbar">
      <h1>${escapeHtml(translate(locale, 'title'))}</h1>
      <small class="checked" data-testid="batch-checked-at" data-role="batch-updated" aria-live="polite"${tipAttrs}>${escapeHtml(updateDisplay.text)}</small>
      <div class="toolbar-actions">
        <button
          type="button"
          class="btn-secondary"
          data-action="refresh-hosts"
          title="${escapeHtml(translate(locale, 'refreshHosts'))}"
        >
          <span>${escapeHtml(translate(locale, 'refreshHosts'))}</span>
        </button>
        <button
          type="button"
          class="primary"
          data-action="retest-all"
          data-role="retest-btn"
          ${disableRetest ? 'disabled' : ''}
        >
          ${renderIcon('again', state.busyProbe ? 'spin' : '')}
          <span data-role="retest-label">${escapeHtml(buttonLabel)}</span>
        </button>
      </div>
    </div>
    ${errorBannerHtml}
    ${cleanupBannerHtml}
    <button
      type="button"
      class="${alertClass}"
      data-action="locate-issue"
      data-machine-id="${escapeHtml(summary.targetMachineId ?? '')}"
      data-service-id="${escapeHtml(summary.targetServiceId ?? '')}"
      title="${escapeHtml(translate(locale, 'jumpAria'))}"
      aria-live="polite"
    >
      ${alertIcon}
      <span>${escapeHtml(summary.text)}</span>
      ${renderIcon('right')}
    </button>
  `
  return { html, summary }
}
