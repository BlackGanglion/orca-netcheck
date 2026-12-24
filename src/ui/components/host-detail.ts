import {
  formatClock,
  formatConfiguredPath,
  formatEgressError,
  formatHttpStatusSummary,
  formatObservedPathDetail,
  formatProbeErrorCategory,
  formatRemoteProbeError,
  formatSampleSequence,
  formatShortConnectionLabel,
  isProbeStale
} from '../../i18n/format'
import { translate } from '../../i18n/locales'
import { FIXED_SERVICE_TARGETS } from '../../shared/services'
import type {
  EgressLookupResult,
  LocalNetworkSnapshot,
  MachineInfo,
  MonitorStatePayload,
  ResolvedLocale,
  ServiceProbeResult
} from '../../shared/types'
import { escapeHtml, renderIcon, renderSchematicLine, renderSchematicNode } from '../icons'
import type { UiState } from '../state'
import { isOptInPendingRemote, isUnsupportedMachine } from './comparison-table'

function formatConfiguredDetail(machine: MachineInfo, locale: ResolvedLocale): string {
  const configured = machine.evidence.orcaConfigured
  if (configured.kind === 'ssh-tunnel') {
    const cleanAddr = configured.endpointRedacted
      ? configured.endpointRedacted.replace(/^wss?:\/\//, '')
      : null
    return cleanAddr
      ? translate(locale, 'techConfiguredSshTunnel', cleanAddr)
      : translate(locale, 'techConfiguredSshTunnelNoAddr')
  }
  const base = formatConfiguredPath(configured.kind, locale)
  if (configured.endpointRedacted && configured.kind !== 'local') {
    return `${base} (${configured.endpointRedacted})`
  }
  return base
}

function formatTechOrigin(machine: MachineInfo, locale: ResolvedLocale): string {
  if (machine.kind === 'local') {
    return translate(locale, 'techOriginLocal')
  }
  if (machine.connected === false) {
    return translate(locale, 'techOriginNotConnected')
  }
  if (isOptInPendingRemote(machine)) {
    return translate(locale, 'techOriginPairedOff')
  }
  if (isUnsupportedMachine(machine)) {
    return translate(locale, 'techOriginUnsupported')
  }
  return translate(locale, 'techOriginPairedRemote')
}

function renderServiceSummaryStrip(
  machine: MachineInfo,
  probes: Record<string, ServiceProbeResult>,
  data: MonitorStatePayload,
  state: UiState,
  effectiveNow: number,
  isBusyThisMachine: boolean
): string {
  const locale = state.resolvedLocale
  const items = FIXED_SERVICE_TARGETS.map((target) => {
    const probe = probes[target.id]
    let statusClass = 'neutral'
    let valueText: string
    if (machine.connected === false) {
      valueText = translate(locale, 'notConnectedTag')
    } else if (isBusyThisMachine) {
      valueText = translate(locale, 'testing')
    } else if (isOptInPendingRemote(machine)) {
      valueText = translate(locale, 'notEnabledTag')
    } else if (isUnsupportedMachine(machine)) {
      valueText = translate(locale, 'unsupportedTag')
    } else if (!probe) {
      valueText = translate(locale, 'untestedTag')
    } else if (probe.status === 'unreachable') {
      statusClass = 'warn'
      valueText = formatProbeErrorCategory(probe.errorCategory, locale)
    } else if (probe.status === 'degraded') {
      statusClass = 'warn'
      valueText = `${translate(locale, 'degradedShort')} (${probe.reachableCount}/${probe.attempts})`
    } else {
      const stale = isProbeStale(probe, effectiveNow, data.staleThresholdMs, data.lastBatchId)
      statusClass = stale ? 'stale' : 'ok'
      const msText = probe.avgLatencyMs !== null ? `${probe.avgLatencyMs} ms` : '—'
      valueText = stale ? `${msText} · ${translate(locale, 'staleTag')}` : msText
    }
    return `
      <div class="detail-svc-item ${statusClass}">
        <span class="detail-svc-name">${escapeHtml(target.name)}</span>
        <b class="detail-svc-val">${escapeHtml(valueText)}</b>
      </div>
    `
  }).join('')
  return `<div class="detail-services-strip" data-testid="detail-services-summary">${items}</div>`
}

function renderDetailActionRow(
  machine: MachineInfo,
  data: MonitorStatePayload,
  state: UiState,
  remainingEgressCooldownMs: number,
  isBusyThisMachine: boolean
): string {
  const locale = state.resolvedLocale
  const isLocal = machine.kind === 'local'
  const enabled = data.settings.enabledRemoteProbeMachineIds.includes(machine.id)
  const anyBusy = state.busyProbe || state.busyRemoteMachineId !== null || isBusyThisMachine

  if (isLocal) {
    const egressEnabled = data.settings.enablePublicEgressLookup
    const cooldownSecs = Math.ceil(Math.max(0, remainingEgressCooldownMs) / 1000)
    const queryDisabled = !egressEnabled || state.busyEgress || cooldownSecs > 0
    const queryLabel = state.busyEgress
      ? translate(locale, 'testing')
      : cooldownSecs > 0
        ? translate(locale, 'retestCooldown', cooldownSecs)
        : translate(locale, 'egressQueryBtn')

    return `
      <div class="detail-actions" data-testid="detail-actions">
        <button
          type="button"
          class="btn-secondary"
          data-action="retest-local"
          ${anyBusy ? 'disabled' : ''}
        >
          ${escapeHtml(translate(locale, isBusyThisMachine ? 'testing' : 'detailRetestBtn'))}
        </button>
        ${
          egressEnabled
            ? `
          <button
            type="button"
            class="btn-secondary"
            data-action="lookup-egress"
            data-role="egress-btn"
            data-machine-id="local"
            ${queryDisabled ? 'disabled' : ''}
          >
            <span data-role="egress-label">${escapeHtml(queryLabel)}</span>
          </button>
        `
            : ''
        }
        <button
          type="button"
          class="btn-secondary"
          data-action="toggle-egress"
          data-enabled="${egressEnabled ? 'true' : 'false'}"
        >
          ${escapeHtml(translate(locale, egressEnabled ? 'egressDisableInlineBtn' : 'egressEnableBtn'))}
        </button>
      </div>
    `
  }

  if (machine.kind === 'paired-runtime' && machine.capability.code !== 'remote-windows-unsupported') {
    if (enabled) {
      return `
        <div class="detail-actions" data-testid="remote-optin-controls">
          ${
            machine.connected !== false
              ? `
            <button
              type="button"
              class="btn-secondary"
              data-action="probe-remote-host"
              data-machine-id="${escapeHtml(machine.id)}"
              ${anyBusy ? 'disabled' : ''}
            >
              ${escapeHtml(translate(locale, isBusyThisMachine ? 'testing' : 'detailRetestBtn'))}
            </button>
          `
              : ''
          }
          <button
            type="button"
            class="btn-secondary"
            data-action="toggle-remote-probe"
            data-machine-id="${escapeHtml(machine.id)}"
            data-enabled="true"
          >
            ${escapeHtml(translate(locale, 'detailDisableBtn'))}
          </button>
        </div>
      `
    }

    if (machine.connected !== false) {
      return `
        <div class="detail-actions" data-testid="remote-optin-controls">
          <button
            type="button"
            class="btn-enable-remote"
            data-action="enable-and-probe-remote"
            data-machine-id="${escapeHtml(machine.id)}"
            data-enabled="false"
            ${anyBusy ? 'disabled' : ''}
          >
            ${renderIcon('terminal')}
            <span>${escapeHtml(translate(locale, 'enableChecksBtn'))}</span>
          </button>
        </div>
      `
    }
  }

  return ''
}

function renderIpSnapshotBlock(
  net: LocalNetworkSnapshot,
  state: UiState
): string {
  const locale = state.resolvedLocale
  const lanText =
    net.lanIpv4.length > 0
      ? net.lanIpv4.map((item) => `${item.address} (${item.interfaceName})`).join(', ')
      : '—'
  const tsList = [...net.tailscaleIpv4, ...net.tailscaleIpv6]
  const tsText =
    tsList.length > 0
      ? tsList.map((item) => `${item.address} (${item.interfaceName})`).join(', ')
      : '—'
  const cgnatPart =
    net.cgnatIpv4.length > 0
      ? ` · CGNAT/VPN ${net.cgnatIpv4.map((item) => `${item.address} (${item.interfaceName})`).join(', ')}`
      : ''
  return `<p><b>${escapeHtml(translate(locale, 'techIpsLabel'))}</b> · LAN ${escapeHtml(lanText)} · Tailscale ${escapeHtml(tsText)}${escapeHtml(cgnatPart)}</p>`
}

function renderTechEgressLine(
  machine: MachineInfo,
  egress: EgressLookupResult | undefined,
  data: MonitorStatePayload,
  state: UiState,
  effectiveNow: number
): string {
  const locale = state.resolvedLocale
  const enabled = data.settings.enablePublicEgressLookup

  let valueText: string
  if (machine.kind !== 'local' && !machine.capability.supported && !isOptInPendingRemote(machine)) {
    valueText = translate(locale, 'egressRemoteBlocked')
  } else if (!enabled) {
    valueText =
      machine.kind === 'local'
        ? translate(locale, 'egressDisabledHint')
        : translate(locale, 'egressRemoteDisabledHint')
  } else if (machine.kind === 'local' && state.busyEgress && !egress) {
    valueText = translate(locale, 'egressLoadingTag')
  } else if (!egress) {
    valueText =
      machine.kind === 'local'
        ? translate(locale, 'uncheckedTag')
        : translate(locale, 'egressRemoteUntestedHint')
  } else if (egress.errorCode) {
    valueText = formatEgressError(egress.errorCode, egress.errorDetail, locale)
  } else {
    const region = egress.region ?? translate(locale, 'egressRegionUnknown')
    const isp = egress.isp ?? translate(locale, 'egressIspUnknown')
    const fb = egress.fallbackUsed ? translate(locale, 'egressFallbackTag') : ''
    valueText = `${egress.ip ?? '—'} · ${region} · ${isp} (${egress.providerName}${fb}, ${formatClock(egress.checkedAt, locale, effectiveNow)})`
  }

  return `<p><b>${escapeHtml(translate(locale, 'techEgressLabel'))}</b> · ${escapeHtml(valueText)}</p>`
}

function renderTechServicesSection(
  machine: MachineInfo,
  probes: Record<string, ServiceProbeResult>,
  data: MonitorStatePayload,
  state: UiState,
  isBusyThisMachine: boolean
): string {
  const locale = state.resolvedLocale
  const remoteErr = data.remoteErrorsByMachine[machine.id]

  if (machine.connected === false) {
    return `<p><b>${escapeHtml(translate(locale, 'techServicesHeading'))}</b></p><p>${escapeHtml(translate(locale, 'detailSubNotConnected'))}</p>`
  }
  if (isBusyThisMachine) {
    return `<p><b>${escapeHtml(translate(locale, 'techServicesHeading'))}</b></p><p>${escapeHtml(translate(locale, 'testingEllipsis'))}</p>`
  }
  if (isOptInPendingRemote(machine)) {
    return `<p><b>${escapeHtml(translate(locale, 'techServicesHeading'))}</b></p><p>${escapeHtml(translate(locale, 'detailSubPreEnable'))}</p>`
  }
  if (isUnsupportedMachine(machine)) {
    const key =
      machine.capability.code === 'remote-windows-unsupported'
        ? 'detailSubWinUnsupported'
        : 'detailSubSshUnsupported'
    return `<p><b>${escapeHtml(translate(locale, 'techServicesHeading'))}</b></p><p>${escapeHtml(translate(locale, key))}</p>`
  }

  const probeEntries = FIXED_SERVICE_TARGETS.map((t) => ({ target: t, probe: probes[t.id] })).filter(
    (item): item is { target: (typeof FIXED_SERVICE_TARGETS)[number]; probe: ServiceProbeResult } =>
      Boolean(item.probe)
  )

  if (probeEntries.length === 0) {
    if (remoteErr) {
      return `<p><b>${escapeHtml(translate(locale, 'techServicesHeading'))}</b></p><p>${escapeHtml(formatRemoteProbeError(remoteErr.code, locale))}</p>`
    }
    return `<p><b>${escapeHtml(translate(locale, 'techServicesHeading'))}</b></p><p>${escapeHtml(translate(locale, machine.kind === 'local' ? 'detailSubUntestedLocal' : 'detailSubUntestedRemote'))}</p>`
  }

  const cards = probeEntries
    .map(({ target, probe }) => {
      const respLine = translate(
        locale,
        'techRespLine',
        probe.reachableCount,
        probe.attempts,
        probe.successRate
      )
      const latencyPart =
        probe.avgLatencyMs !== null
          ? ` · ${translate(locale, 'techLatencyStats', probe.avgLatencyMs, probe.minLatencyMs ?? probe.avgLatencyMs, probe.maxLatencyMs ?? probe.avgLatencyMs)}`
          : probe.errorCategory
            ? ` · ${formatProbeErrorCategory(probe.errorCategory, locale)}`
            : ''
      const httpSummary = formatHttpStatusSummary(probe, locale)
      const sampleSeq = formatSampleSequence(probe, locale)
      const colon = locale === 'zh-CN' ? '：' : ': '
      const httpRow = httpSummary
        ? `<p><b>${escapeHtml(translate(locale, 'techHttpCodesLabel'))}</b> · ${escapeHtml(httpSummary)}${sampleSeq ? ` · ${escapeHtml(translate(locale, 'techSamplesLabel'))}${colon}${escapeHtml(sampleSeq)}` : ''}</p>`
        : sampleSeq
          ? `<p><b>${escapeHtml(translate(locale, 'techSamplesLabel'))}</b> · ${escapeHtml(sampleSeq)}</p>`
          : ''
      const segRow = probe.avgSegments
        ? `<p>${escapeHtml(
            translate(
              locale,
              'techSegmentsInline',
              probe.avgSegments.dnsMs,
              probe.avgSegments.tcpMs,
              probe.avgSegments.tlsMs,
              probe.avgSegments.ttfbMs,
              probe.resolvedFamily ?? 'IP'
            )
          )}</p>`
        : `<p>${escapeHtml(translate(locale, 'noSegmentsLine'))}</p>`

      return `
        <div class="tech-service-card" data-testid="tech-service-${escapeHtml(target.id)}">
          <p><b>${escapeHtml(target.name)}</b> <span class="dim">${escapeHtml(target.host)}</span> · ${escapeHtml(respLine)}${escapeHtml(latencyPart)}</p>
          ${httpRow}
          ${segRow}
        </div>
      `
    })
    .join('')

  return `
    <p><b>${escapeHtml(translate(locale, 'techServicesHeading'))}</b></p>
    ${cards}
    <p class="privacy-note">${escapeHtml(translate(locale, 'techServicesNote'))}</p>
  `
}

export function renderHostDetailRow(
  machine: MachineInfo,
  data: MonitorStatePayload,
  state: UiState,
  remainingEgressCooldownMs = 0,
  nowMs = Date.now()
): string {
  const locale = state.resolvedLocale
  const effectiveNow = Math.max(nowMs, data.generatedAt)
  const probes = data.probesByMachine[machine.id] ?? {}
  const egress = data.egressByMachine[machine.id]
  const remoteNet = data.remoteNetworksByMachine[machine.id]
  const remoteIdentity = data.remoteIdentityByMachine[machine.id]
  const remoteErr = data.remoteErrorsByMachine[machine.id]
  const cleanupWarning = data.remoteCleanupWarningsByMachine?.[machine.id]

  const isLocal = machine.kind === 'local'
  const isNotConnected = machine.connected === false
  const isOptIn = isOptInPendingRemote(machine)
  const isUnsup = isUnsupportedMachine(machine)
  const isBusyThisMachine =
    (state.busyProbe && (isLocal || machine.capability.supported)) ||
    state.busyRemoteMachineId === machine.id ||
    Boolean(state.remoteActionPhaseByMachine[machine.id])
  const proofOpen = state.proofOpenByMachine[machine.id] === true

  const originLabel = isLocal
    ? translate(locale, 'detailOriginLocal')
    : translate(locale, 'detailOriginRemote', machine.label)

  const testedItems = FIXED_SERVICE_TARGETS.map((t) => ({ target: t, probe: probes[t.id] })).filter(
    (item): item is { target: (typeof FIXED_SERVICE_TARGETS)[number]; probe: ServiceProbeResult } =>
      Boolean(item.probe)
  )
  const failingItems = testedItems.filter(
    ({ probe }) => probe.status === 'unreachable' || probe.status === 'degraded'
  )
  const okCount = testedItems.length - failingItems.length
  const allStale =
    testedItems.length > 0 &&
    testedItems.every(({ probe }) =>
      isProbeStale(probe, effectiveNow, data.staleThresholdMs, data.lastBatchId)
    )
  const latestDeviceSampleAt = testedItems.reduce<number | null>(
    (latest, { probe }) => (latest === null || probe.checkedAt > latest ? probe.checkedAt : latest),
    null
  )

  let headline: string
  let subline: string
  let hopStatus: 'ok' | 'warn' | 'unknown' | 'busy'
  let hopLabel: string

  if (isNotConnected) {
    headline = translate(locale, 'detailNotConnected', machine.label)
    subline = translate(locale, 'detailSubNotConnected')
    hopStatus = 'unknown'
    hopLabel = translate(locale, 'notConnectedTag')
  } else if (isBusyThisMachine) {
    headline = translate(locale, 'detailChecking', machine.label)
    subline = translate(locale, 'summaryTesting')
    hopStatus = 'busy'
    hopLabel = translate(locale, 'testing')
  } else if (isOptIn) {
    headline = translate(locale, 'detailNotEnabled', machine.label)
    subline = translate(locale, 'detailSubPreEnable')
    hopStatus = 'unknown'
    hopLabel = translate(locale, 'notEnabledTag')
  } else if (isUnsup) {
    headline = translate(locale, 'detailUnsupported', machine.label)
    subline = translate(
      locale,
      machine.capability.code === 'remote-windows-unsupported'
        ? 'detailSubWinUnsupported'
        : 'detailSubSshUnsupported'
    )
    hopStatus = 'unknown'
    hopLabel = translate(locale, 'unsupportedTag')
  } else if (testedItems.length === 0) {
    if (remoteErr) {
      headline = translate(locale, 'detailProbeFailed', machine.label)
      subline = translate(locale, 'detailSubProbeFailed', formatRemoteProbeError(remoteErr.code, locale))
      hopStatus = 'warn'
      hopLabel = translate(locale, 'remoteProbeFailedInline')
    } else {
      headline = translate(locale, 'detailUntested', machine.label)
      subline = translate(locale, isLocal ? 'detailSubUntestedLocal' : 'detailSubUntestedRemote')
      hopStatus = 'unknown'
      hopLabel = translate(locale, 'untestedTag')
    }
  } else if (failingItems.length === 0) {
    headline = translate(locale, allStale ? 'detailAllOkStale' : 'detailAllOk', machine.label)
    subline = allStale
      ? translate(locale, 'detailSubStale', formatClock(latestDeviceSampleAt, locale, effectiveNow))
      : translate(locale, 'detailSubAllOk', originLabel)
    hopStatus = 'ok'
    hopLabel = translate(locale, 'reachable')
  } else if (okCount === 0) {
    headline = translate(locale, 'detailAllFail', machine.label)
    subline = translate(locale, 'detailSubFail', originLabel)
    hopStatus = 'warn'
    hopLabel = formatProbeErrorCategory(failingItems[0]!.probe.errorCategory, locale)
  } else if (failingItems.length === 1) {
    const failed = failingItems[0]!
    const reason =
      failed.probe.status === 'unreachable'
        ? formatProbeErrorCategory(failed.probe.errorCategory, locale)
        : translate(locale, 'degraded')
    headline = translate(locale, 'detailSomeFailOne', okCount, failed.target.name, reason)
    subline = translate(locale, 'detailSubFail', originLabel)
    hopStatus = 'warn'
    hopLabel = reason
  } else {
    const sep = locale === 'zh-CN' ? '、' : ', '
    const names = failingItems.map((x) => x.target.name).join(sep)
    headline = translate(locale, 'detailSomeFailMulti', okCount, names)
    subline = translate(locale, 'detailSubFail', originLabel)
    hopStatus = 'warn'
    hopLabel = translate(locale, 'degradedShort')
  }

  const connLabel = formatShortConnectionLabel(machine, locale)
  const colon = locale === 'zh-CN' ? '：' : ': '
  const metaParts = [
    `${translate(locale, 'detailConnModeLabel')}${colon}${connLabel}`,
    `${translate(locale, 'detailOriginLabel')}${colon}${originLabel}`
  ]
  if (latestDeviceSampleAt !== null) {
    metaParts.push(
      translate(locale, 'sampleTime', formatClock(latestDeviceSampleAt, locale, effectiveNow))
    )
  }

  const linkToHostHtml = !isLocal
    ? `${renderSchematicLine(isNotConnected ? 'unknown' : 'ok', connLabel)}${renderSchematicNode('host', machine.label)}`
    : ''
  const targetNodeTitle = locale === 'zh-CN' ? '4 项公开服务' : '4 Services'

  const cleanupWarningHtml = cleanupWarning
    ? `<p class="banner-error" role="alert">${renderIcon('warn')}<span>${escapeHtml(translate(locale, 'remoteCleanupWarningBanner', machine.label, cleanupWarning.terminalTitle))}</span></p>`
    : ''

  const showSshAuth =
    machine.kind === 'ssh' || machine.evidence.orcaConfigured.kind === 'ssh-tunnel'
  const remoteIdentityHtml = remoteIdentity
    ? `<p><b>${escapeHtml(translate(locale, 'techHostLabel'))}</b> · ${escapeHtml(`${remoteIdentity.hostname} (${remoteIdentity.platform}/${remoteIdentity.arch})`)}</p>`
    : ''
  const ipBlockHtml = isLocal
    ? renderIpSnapshotBlock(data.localNetwork, state)
    : remoteNet
      ? renderIpSnapshotBlock(remoteNet, state)
      : ''

  const evidenceHtml = `
    <div class="evidence-col" data-testid="evidence-panel">
      <p><b>${escapeHtml(translate(locale, 'techConnHeading'))}</b></p>
      <p><b>${escapeHtml(translate(locale, 'techConfiguredLabel'))}</b> · ${escapeHtml(formatConfiguredDetail(machine, locale))}</p>
      <p><b>${escapeHtml(translate(locale, 'techObservedLabel'))}</b> · ${escapeHtml(formatObservedPathDetail(machine.evidence, locale))}</p>
      ${showSshAuth ? `<p><b>${escapeHtml(translate(locale, 'techSshAuthLabel'))}</b> · ${escapeHtml(translate(locale, 'techSshAuthUnverified'))}</p>` : ''}
      <p><b>${escapeHtml(translate(locale, 'techOriginLabel'))}</b> · ${escapeHtml(formatTechOrigin(machine, locale))}</p>
      ${remoteIdentityHtml}
      ${ipBlockHtml}
      ${renderTechEgressLine(machine, egress, data, state, effectiveNow)}
      <p class="privacy-note">${escapeHtml(translate(locale, 'techEgressPrivacyNote'))}</p>
      ${machine.kind === 'paired-runtime' ? `<p class="privacy-note">${escapeHtml(translate(locale, 'techRemotePrivacyNote'))}</p>` : ''}
    </div>
  `

  const colspan = state.narrow ? 3 : 6

  return `
    <tr class="detail-row" data-detail-for="${escapeHtml(machine.id)}">
      <td class="info" colspan="${colspan}">
        <div class="split">
          <div class="path">
            ${renderSchematicNode('mac', isLocal ? machine.label : 'Orca')}
            ${linkToHostHtml}
            ${renderSchematicLine(hopStatus, hopLabel)}
            ${renderSchematicNode('cloud', targetNodeTitle)}
          </div>
          <div>
            <h2 data-testid="detail-headline">${escapeHtml(headline)}</h2>
            <p data-testid="detail-subline">${escapeHtml(subline)}</p>
            ${cleanupWarningHtml}
            ${renderServiceSummaryStrip(machine, probes, data, state, effectiveNow, isBusyThisMachine)}
            <p class="detail-meta-line" data-testid="detail-meta-line">${escapeHtml(metaParts.join(' · '))}</p>
            ${renderDetailActionRow(machine, data, state, remainingEgressCooldownMs, isBusyThisMachine)}
            <details data-action="toggle-proof" data-machine-id="${escapeHtml(machine.id)}"${proofOpen ? ' open' : ''}>
              <summary>${renderIcon('right')}<span>${escapeHtml(translate(locale, 'techDetailsSummary'))}</span></summary>
            </details>
          </div>
        </div>
        <div class="proof"${proofOpen ? '' : ' style="display:none"'}>
          <div class="service-col">
            ${renderTechServicesSection(machine, probes, data, state, isBusyThisMachine)}
          </div>
          ${evidenceHtml}
        </div>
      </td>
    </tr>
  `
}
