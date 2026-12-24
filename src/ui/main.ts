import { isProbeStale, resolveLocale } from '../i18n/format'
import { translate } from '../i18n/locales'
import type {
  AppearanceSetting,
  AutoRefreshIntervalMinutes,
  LanguageSetting,
  MonitorStatePayload
} from '../shared/types'
import { createOrcaBridge, type NetCheckBridge } from './bridge'
import { isValidFocusService, renderComparisonTable } from './components/comparison-table'
import { renderHeader } from './components/header'
import { computeBatchUpdateDisplay, renderToolbar } from './components/toolbar'
import { escapeHtml } from './icons'
import { createInitialUiState, type UiState } from './state'
import { applyThemeMode, resolveTheme } from './theme'

const NARROW_BREAKPOINT = '(max-width: 890px)'

type FocusDescriptor =
  | { kind: 'id'; id: string }
  | { kind: 'action'; action: string; machineId: string | null; serviceId: string | null }
  | { kind: 'summary'; machineId: string }

function extractErrorMessage(error: unknown): { code: string | null; message: string } {
  const err = error as { code?: unknown; message?: unknown } | null
  const code = typeof err?.code === 'string' ? err.code : null
  const message = typeof err?.message === 'string' ? err.message : String(error)
  return { code, message }
}

function captureFocus(root: HTMLElement): FocusDescriptor | null {
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || !root.contains(active)) {
    return null
  }
  if (active.id) {
    return { kind: 'id', id: active.id }
  }
  if (active.tagName === 'SUMMARY') {
    const details = active.closest<HTMLElement>('details[data-machine-id]')
    const machineId = details?.getAttribute('data-machine-id')
    if (machineId) {
      return { kind: 'summary', machineId }
    }
  }
  const action = active.getAttribute('data-action')
  if (action) {
    return {
      kind: 'action',
      action,
      machineId: active.getAttribute('data-machine-id'),
      serviceId: active.getAttribute('data-service-id')
    }
  }
  return null
}

function restoreFocus(root: HTMLElement, desc: FocusDescriptor | null): void {
  if (!desc) {
    return
  }
  let target: HTMLElement | null = null
  if (desc.kind === 'id') {
    target = document.getElementById(desc.id)
  } else if (desc.kind === 'summary') {
    target = root.querySelector<HTMLElement>(
      `details[data-machine-id="${CSS.escape(desc.machineId)}"] > summary`
    )
  } else {
    let selector = `[data-action="${CSS.escape(desc.action)}"]`
    if (desc.machineId !== null) {
      selector += `[data-machine-id="${CSS.escape(desc.machineId)}"]`
    }
    if (desc.serviceId !== null) {
      selector += `[data-service-id="${CSS.escape(desc.serviceId)}"]`
    }
    target = root.querySelector<HTMLElement>(selector)
  }
  target?.focus({ preventScroll: true })
}

class NetCheckApp {
  private readonly root: HTMLElement
  private readonly bridge: NetCheckBridge
  private readonly narrowQuery: MediaQueryList
  private readonly darkQuery: MediaQueryList
  private readonly state: UiState
  private tooltipEl: HTMLElement | null = null
  private cooldownTimer: ReturnType<typeof setInterval> | null = null
  private stalenessTimer: ReturnType<typeof setInterval> | null = null
  private autoRefreshTimer: ReturnType<typeof setTimeout> | null = null
  private batchCooldownEndsAt = 0
  private egressCooldownEndsAt = 0
  private lastKnownStaleSignature = ''
  private autoEgressTriggered = false
  private readonly activeRemoteOps = new Set<string>()

  constructor(root: HTMLElement, bridge: NetCheckBridge) {
    this.root = root
    this.bridge = bridge
    this.narrowQuery = window.matchMedia(NARROW_BREAKPOINT)
    this.darkQuery = window.matchMedia('(prefers-color-scheme: dark)')

    this.state = createInitialUiState({
      hostLocale: bridge.getHostLocale(),
      hostTheme: bridge.getInitialTheme(),
      narrow: this.narrowQuery.matches
    })
    this.syncLocaleAndTheme()
    this.bindGlobalListeners()
    this.startStalenessWatcher()
    this.render()
    void this.loadInitialState()
  }

  private syncLocaleAndTheme(): void {
    this.state.resolvedLocale = resolveLocale(this.state.language, this.state.hostLocale)
    this.state.resolvedTheme = resolveTheme(
      this.state.appearance,
      this.state.hostTheme,
      this.darkQuery.matches
    )
    document.documentElement.lang = this.state.resolvedLocale
    document.title = `Orca NetCheck · ${translate(this.state.resolvedLocale, 'brand')}`
    applyThemeMode(this.state.resolvedTheme, this.state.appearance !== 'auto')
  }

  private remainingBatchCooldownMs(): number {
    return Math.max(0, this.batchCooldownEndsAt - Date.now())
  }

  private remainingEgressCooldownMs(): number {
    return Math.max(0, this.egressCooldownEndsAt - Date.now())
  }

  private computeStaleSignature(nowMs: number): string {
    const data = this.state.data
    if (!data) {
      return ''
    }
    const effectiveNow = Math.max(nowMs, data.generatedAt)
    const parts: string[] = []
    for (const [machineId, probes] of Object.entries(data.probesByMachine)) {
      for (const [targetId, probe] of Object.entries(probes)) {
        const stale = isProbeStale(probe, effectiveNow, data.staleThresholdMs, data.lastBatchId)
        parts.push(`${machineId}:${targetId}:${stale ? 1 : 0}`)
      }
    }
    return parts.sort().join('|')
  }

  private updateRelativeTimeDom(): void {
    const el = this.root.querySelector<HTMLElement>('[data-role="batch-updated"]')
    if (!el || !this.state.data) {
      return
    }
    const display = computeBatchUpdateDisplay(this.state.data, this.state, Date.now())
    el.textContent = display.text
    if (display.tooltip) {
      el.setAttribute('title', display.tooltip)
      el.setAttribute('data-tip', display.tooltip)
      el.setAttribute('tabindex', '0')
    } else {
      el.removeAttribute('title')
      el.removeAttribute('data-tip')
      el.removeAttribute('tabindex')
    }
  }

  private clearAutoRefreshTimer(): void {
    if (this.autoRefreshTimer) {
      clearTimeout(this.autoRefreshTimer)
      this.autoRefreshTimer = null
    }
  }

  private scheduleAutoRefresh(): void {
    this.clearAutoRefreshTimer()
    const mins = this.state.autoRefreshIntervalMinutes
    if (mins <= 0 || document.visibilityState !== 'visible') {
      return
    }
    const delayMs = mins * 60 * 1000
    this.autoRefreshTimer = setTimeout(() => {
      this.autoRefreshTimer = null
      void this.handleAutoRefreshTick()
    }, delayMs)
  }

  private async handleAutoRefreshTick(): Promise<void> {
    if (this.state.autoRefreshIntervalMinutes <= 0 || document.visibilityState !== 'visible') {
      return
    }
    if (
      this.state.busyProbe ||
      this.state.busyRemoteMachineId !== null ||
      this.remainingBatchCooldownMs() > 0
    ) {
      this.scheduleAutoRefresh()
      return
    }
    await this.runBatchProbe({ isAuto: true })
    this.scheduleAutoRefresh()
  }

  private startStalenessWatcher(): void {
    this.stalenessTimer = setInterval(() => {
      if (!this.state.data || this.state.busyProbe) {
        return
      }
      this.updateRelativeTimeDom()
      const nextSig = this.computeStaleSignature(Date.now())
      if (nextSig !== this.lastKnownStaleSignature) {
        this.lastKnownStaleSignature = nextSig
        this.render()
      }
    }, 15_000)
  }

  /** Updates only cooldown button labels/disabled state in place so focus & menus stay intact. */
  private updateCooldownDom(): void {
    const batchMs = this.remainingBatchCooldownMs()
    const egressMs = this.remainingEgressCooldownMs()
    const locale = this.state.resolvedLocale

    const retestBtn = this.root.querySelector<HTMLButtonElement>('[data-role="retest-btn"]')
    const retestLabel = this.root.querySelector<HTMLElement>('[data-role="retest-label"]')
    if (retestBtn && retestLabel && !this.state.busyProbe) {
      const secs = Math.ceil(batchMs / 1000)
      retestBtn.disabled = secs > 0 || this.state.busyRemoteMachineId !== null
      retestLabel.textContent =
        secs > 0 ? translate(locale, 'retestCooldown', secs) : translate(locale, 'retestAll')
    }

    const egressBtn = this.root.querySelector<HTMLButtonElement>('[data-role="egress-btn"]')
    const egressLabel = this.root.querySelector<HTMLElement>('[data-role="egress-label"]')
    if (egressBtn && egressLabel && !this.state.busyEgress) {
      const secs = Math.ceil(egressMs / 1000)
      egressBtn.disabled = secs > 0
      egressLabel.textContent =
        secs > 0 ? translate(locale, 'retestCooldown', secs) : translate(locale, 'egressQueryBtn')
    }

    if (batchMs <= 0 && egressMs <= 0 && this.cooldownTimer) {
      clearInterval(this.cooldownTimer)
      this.cooldownTimer = null
    }
  }

  private syncCooldownTimers(payload: MonitorStatePayload): void {
    const now = Date.now()
    this.batchCooldownEndsAt =
      payload.cooldowns.batchProbeRetryAfterMs > 0
        ? now + payload.cooldowns.batchProbeRetryAfterMs
        : 0
    this.egressCooldownEndsAt =
      payload.cooldowns.egressRetryAfterMs > 0 ? now + payload.cooldowns.egressRetryAfterMs : 0

    if (this.cooldownTimer) {
      clearInterval(this.cooldownTimer)
      this.cooldownTimer = null
    }
    if (this.remainingBatchCooldownMs() > 0 || this.remainingEgressCooldownMs() > 0) {
      this.cooldownTimer = setInterval(() => this.updateCooldownDom(), 1000)
    }
  }

  private applyServerState(payload: MonitorStatePayload): void {
    const prevAutoRefresh = this.state.autoRefreshIntervalMinutes
    this.state.data = payload
    this.state.loadError = null
    this.state.language = payload.settings.language
    this.state.appearance = payload.settings.appearance
    this.state.autoRefreshIntervalMinutes = payload.settings.autoRefreshIntervalMinutes
    this.syncLocaleAndTheme()
    this.syncCooldownTimers(payload)
    this.lastKnownStaleSignature = this.computeStaleSignature(Date.now())
    if (
      prevAutoRefresh !== this.state.autoRefreshIntervalMinutes ||
      (this.state.autoRefreshIntervalMinutes > 0 && !this.autoRefreshTimer)
    ) {
      this.scheduleAutoRefresh()
    }
    this.render()
  }

  private async loadInitialState(): Promise<void> {
    try {
      // Paint immediately from warm worker state, then refresh CLI host metadata in the background
      const cached = await this.bridge.getState({ refreshHosts: false })
      this.applyServerState(cached)
      if (
        !this.autoEgressTriggered &&
        cached.settings.enablePublicEgressLookup &&
        !cached.egressByMachine.local &&
        cached.cooldowns.egressRetryAfterMs === 0
      ) {
        this.autoEgressTriggered = true
        void this.runEgressLookup('local', true)
      }
      void this.bridge
        .getState({ refreshHosts: true })
        .then((refreshed) => this.applyServerState(refreshed))
        .catch(() => undefined)
    } catch (error) {
      const info = extractErrorMessage(error)
      this.state.loadError = translate(this.state.resolvedLocale, 'loadError', info.message)
      this.render()
    }
  }

  private async refreshHosts(): Promise<void> {
    try {
      this.state.errorBanner = null
      const payload = await this.bridge.getState({ refreshHosts: true })
      this.applyServerState(payload)
    } catch (error) {
      const info = extractErrorMessage(error)
      this.state.errorBanner = translate(this.state.resolvedLocale, 'loadError', info.message)
      this.render()
    }
  }

  private hideTooltip(): void {
    if (this.tooltipEl) {
      this.tooltipEl.remove()
      this.tooltipEl = null
    }
  }

  private showTooltip(target: HTMLElement): void {
    this.hideTooltip()
    const text = target.getAttribute('data-tip') || target.getAttribute('aria-label')
    if (!text) {
      return
    }
    const tip = document.createElement('span')
    tip.className = 'tip'
    tip.setAttribute('role', 'tooltip')
    tip.textContent = text
    document.body.append(tip)
    this.tooltipEl = tip
    const rect = target.getBoundingClientRect()
    const top = rect.top > 40 ? rect.top - tip.offsetHeight - 4 : rect.bottom + 4
    const left = Math.max(
      4,
      Math.min(
        window.innerWidth - tip.offsetWidth - 4,
        rect.left + rect.width / 2 - tip.offsetWidth / 2
      )
    )
    tip.style.top = `${top}px`
    tip.style.left = `${left}px`
  }

  private closeSettings(restoreButtonFocus = false): void {
    if (!this.state.settingsOpen) {
      return
    }
    this.state.settingsOpen = false
    this.render()
    if (restoreButtonFocus) {
      document.getElementById('netcheck-settings-btn')?.focus({ preventScroll: true })
    }
  }

  private bindGlobalListeners(): void {
    this.narrowQuery.addEventListener('change', (ev) => {
      this.state.narrow = ev.matches
      this.hideTooltip()
      this.render()
    })

    this.darkQuery.addEventListener('change', () => {
      this.syncLocaleAndTheme()
    })

    this.bridge.onThemeChange((scheme) => {
      this.state.hostTheme = scheme
      this.syncLocaleAndTheme()
    })

    this.bridge.onStateUpdated((payload) => {
      this.applyServerState(payload)
    })

    window.addEventListener('scroll', () => this.hideTooltip(), { passive: true })
    window.addEventListener('resize', () => this.hideTooltip(), { passive: true })
    window.addEventListener('pagehide', () => {
      if (this.cooldownTimer) clearInterval(this.cooldownTimer)
      if (this.stalenessTimer) clearInterval(this.stalenessTimer)
      this.clearAutoRefreshTimer()
    })

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.updateRelativeTimeDom()
        // Never burst catch-up runs on restore: schedule one clean timer from now
        this.scheduleAutoRefresh()
      } else {
        this.clearAutoRefreshTimer()
      }
    })

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.state.settingsOpen) {
        event.preventDefault()
        this.closeSettings(true)
      }
    })

    document.addEventListener('click', (event) => {
      if (!this.state.settingsOpen) {
        return
      }
      const target = event.target as HTMLElement | null
      if (!target?.closest('.settings-anchor')) {
        this.closeSettings(false)
      }
    })

    this.root.addEventListener('click', (event) => {
      const rawTarget = event.target as HTMLElement | null
      const target = rawTarget?.closest<HTMLElement>('[data-action]')
      if (!target) {
        if (rawTarget?.closest('[data-no-row-toggle="true"]')) {
          return
        }
        const row = rawTarget?.closest<HTMLElement>('tr[data-machine-row]')
        if (row) {
          const machineId = row.getAttribute('data-machine-row')
          if (machineId) {
            this.toggleMachine(machineId)
          }
        }
        return
      }
      if (target instanceof HTMLButtonElement && target.disabled) {
        return
      }
      void this.handleClickAction(target)
    })

    this.root.addEventListener('change', (event) => {
      const target = event.target as HTMLSelectElement | null
      if (!target) {
        return
      }
      const action = target.getAttribute('data-action')
      if (action === 'language') {
        void this.handleLanguageChange(target.value as LanguageSetting)
      } else if (action === 'appearance') {
        void this.handleAppearanceChange(target.value as AppearanceSetting)
      } else if (action === 'auto-refresh') {
        const parsed = Number(target.value)
        const nextInterval: AutoRefreshIntervalMinutes =
          parsed === 5 || parsed === 15 || parsed === 30 ? parsed : 0
        void this.handleAutoRefreshChange(nextInterval)
      }
    })

    this.root.addEventListener(
      'toggle',
      (event) => {
        const el = event.target as HTMLDetailsElement | null
        if (!el || el.getAttribute('data-action') !== 'toggle-proof') {
          return
        }
        const machineId = el.getAttribute('data-machine-id')
        if (!machineId) {
          return
        }
        this.state.proofOpenByMachine[machineId] = el.open
        const detailRow = el.closest<HTMLElement>('tr.detail-row')
        const proofEl = detailRow?.querySelector<HTMLElement>('.proof')
        if (proofEl) {
          proofEl.style.display = el.open ? '' : 'none'
        }
      },
      true
    )

    this.root.addEventListener('mouseover', (event) => {
      const tipTarget = (event.target as HTMLElement | null)?.closest<HTMLElement>(
        '.badge[data-tip], .checked[data-tip]'
      )
      if (tipTarget) {
        this.showTooltip(tipTarget)
      }
    })

    this.root.addEventListener('mouseout', (event) => {
      const tipTarget = (event.target as HTMLElement | null)?.closest<HTMLElement>(
        '.badge[data-tip], .checked[data-tip]'
      )
      if (tipTarget) {
        this.hideTooltip()
      }
    })

    this.root.addEventListener('focusin', (event) => {
      const tipTarget = (event.target as HTMLElement | null)?.closest<HTMLElement>(
        '.badge[data-tip], .checked[data-tip]'
      )
      if (tipTarget) {
        this.showTooltip(tipTarget)
      }
    })

    this.root.addEventListener('focusout', (event) => {
      const tipTarget = (event.target as HTMLElement | null)?.closest<HTMLElement>(
        '.badge[data-tip], .checked[data-tip]'
      )
      if (tipTarget) {
        this.hideTooltip()
      }
    })
  }

  private toggleMachine(machineId: string): void {
    this.state.openedMachineId = this.state.openedMachineId === machineId ? null : machineId
    this.render()
  }

  private async handleClickAction(el: HTMLElement): Promise<void> {
    const action = el.getAttribute('data-action')
    if (action === 'toggle-settings') {
      const next = !this.state.settingsOpen
      this.state.settingsOpen = next
      this.render()
      if (next) {
        document.getElementById('netcheck-language')?.focus({ preventScroll: true })
      } else {
        document.getElementById('netcheck-settings-btn')?.focus({ preventScroll: true })
      }
      return
    }

    if (action === 'focus-service') {
      const serviceId = el.getAttribute('data-service-id') ?? undefined
      if (isValidFocusService(serviceId)) {
        this.state.focusService = serviceId
        this.render()
      }
      return
    }

    if (action === 'toggle-row') {
      const machineId = el.getAttribute('data-machine-id')
      if (machineId) {
        this.toggleMachine(machineId)
      }
      return
    }

    if (action === 'toggle-row-badge') {
      const machineId = el.getAttribute('data-machine-id')
      const serviceId = el.getAttribute('data-service-id') ?? undefined
      if (isValidFocusService(serviceId)) {
        this.state.focusService = serviceId
      }
      if (machineId) {
        this.toggleMachine(machineId)
      }
      return
    }

    if (action === 'locate-issue') {
      const machineId = el.getAttribute('data-machine-id')
      const serviceId = el.getAttribute('data-service-id') ?? undefined
      if (isValidFocusService(serviceId)) {
        this.state.focusService = serviceId
      }
      if (machineId) {
        this.state.openedMachineId = machineId
      }
      this.render()
      const pickedBtn = this.root.querySelector<HTMLElement>('.picked .machine')
      pickedBtn?.focus({ preventScroll: true })
      pickedBtn?.closest('tr')?.scrollIntoView({ block: 'nearest' })
      return
    }

    if (action === 'refresh-hosts') {
      await this.refreshHosts()
      return
    }

    if (action === 'retest-all') {
      await this.runBatchProbe({ isAuto: false })
      return
    }

    if (action === 'retest-local') {
      await this.runBatchProbe({ isAuto: false, machineId: 'local' })
      return
    }

    if (action === 'enable-and-probe-remote') {
      const machineId = el.getAttribute('data-machine-id')
      if (machineId) {
        await this.enableAndProbeRemote(machineId)
      }
      return
    }

    if (action === 'toggle-remote-probe') {
      const machineId = el.getAttribute('data-machine-id')
      const currentlyEnabled = el.getAttribute('data-enabled') === 'true'
      if (!machineId || !this.state.data) {
        return
      }
      if (!currentlyEnabled) {
        await this.enableAndProbeRemote(machineId)
        return
      }
      const currentList = this.state.data.settings.enabledRemoteProbeMachineIds
      const nextList = currentList.filter((id) => id !== machineId)
      try {
        this.state.errorBanner = null
        this.activeRemoteOps.delete(machineId)
        delete this.state.remoteActionPhaseByMachine[machineId]
        delete this.state.remoteActionErrorByMachine[machineId]
        if (this.state.busyRemoteMachineId === machineId) {
          this.state.busyRemoteMachineId = null
        }
        const payload = await this.bridge.updateSettings({
          enabledRemoteProbeMachineIds: nextList
        })
        this.applyServerState(payload)
      } catch {
        this.state.errorBanner = translate(this.state.resolvedLocale, 'settingsErrorBanner')
        this.render()
      }
      return
    }

    if (action === 'probe-remote-host') {
      const machineId = el.getAttribute('data-machine-id')
      if (machineId) {
        await this.runSingleRemoteProbe(machineId)
      }
      return
    }

    if (action === 'toggle-egress') {
      const currentlyEnabled = el.getAttribute('data-enabled') === 'true'
      const nextEnabled = !currentlyEnabled
      try {
        this.state.errorBanner = null
        const payload = await this.bridge.updateSettings({
          enablePublicEgressLookup: nextEnabled
        })
        this.applyServerState(payload)
        if (
          nextEnabled &&
          !payload.egressByMachine.local &&
          payload.cooldowns.egressRetryAfterMs === 0
        ) {
          void this.runEgressLookup('local', true)
        }
      } catch {
        this.state.errorBanner = translate(this.state.resolvedLocale, 'settingsErrorBanner')
        this.render()
      }
      return
    }

    if (action === 'lookup-egress') {
      const machineId = el.getAttribute('data-machine-id') || 'local'
      await this.runEgressLookup(machineId, false)
    }
  }

  private async handleLanguageChange(language: LanguageSetting): Promise<void> {
    const prev = this.state.language
    this.state.language = language
    this.syncLocaleAndTheme()
    this.render()
    try {
      this.state.errorBanner = null
      const payload = await this.bridge.updateSettings({ language })
      this.applyServerState(payload)
    } catch {
      this.state.language = prev
      this.syncLocaleAndTheme()
      this.state.errorBanner = translate(this.state.resolvedLocale, 'settingsErrorBanner')
      this.render()
    }
  }

  private async handleAppearanceChange(appearance: AppearanceSetting): Promise<void> {
    const prev = this.state.appearance
    this.state.appearance = appearance
    this.syncLocaleAndTheme()
    this.render()
    try {
      this.state.errorBanner = null
      const payload = await this.bridge.updateSettings({ appearance })
      this.applyServerState(payload)
    } catch {
      this.state.appearance = prev
      this.syncLocaleAndTheme()
      this.state.errorBanner = translate(this.state.resolvedLocale, 'settingsErrorBanner')
      this.render()
    }
  }

  private async handleAutoRefreshChange(interval: AutoRefreshIntervalMinutes): Promise<void> {
    const prev = this.state.autoRefreshIntervalMinutes
    this.state.autoRefreshIntervalMinutes = interval
    this.scheduleAutoRefresh()
    this.render()
    try {
      this.state.errorBanner = null
      const payload = await this.bridge.updateSettings({ autoRefreshIntervalMinutes: interval })
      this.applyServerState(payload)
    } catch {
      this.state.autoRefreshIntervalMinutes = prev
      this.scheduleAutoRefresh()
      this.state.errorBanner = translate(this.state.resolvedLocale, 'settingsErrorBanner')
      this.render()
    }
  }

  private restorePostRemoteActionFocus(machineId: string): void {
    const active = document.activeElement
    if (active && active !== document.body && this.root.contains(active)) {
      return
    }
    const retryBtn = this.root.querySelector<HTMLElement>(
      `tr[data-machine-row="${CSS.escape(machineId)}"] [data-testid="remote-optin-cell"] button:not(:disabled)`
    )
    if (retryBtn) {
      retryBtn.focus({ preventScroll: true })
      return
    }
    const rowBtn = this.root.querySelector<HTMLElement>(
      `tr[data-machine-row="${CSS.escape(machineId)}"] button.machine`
    )
    rowBtn?.focus({ preventScroll: true })
  }

  private async runBatchProbe(options?: { isAuto?: boolean; machineId?: 'all' | 'local' }): Promise<void> {
    const isAuto = options?.isAuto === true
    const targetMachine = options?.machineId ?? 'all'
    if (this.state.busyProbe || this.state.busyRemoteMachineId !== null) {
      return
    }
    this.clearAutoRefreshTimer()
    this.state.busyProbe = true
    if (!isAuto) {
      this.state.errorBanner = null
    }
    for (const id of Object.keys(this.state.remoteActionErrorByMachine)) {
      if (this.state.remoteActionErrorByMachine[id]?.stage === 'probe') {
        delete this.state.remoteActionErrorByMachine[id]
      }
    }
    this.render()

    try {
      const output = await this.bridge.probeServices({ machineId: targetMachine })
      this.state.busyProbe = false
      if (!isAuto) {
        if (output.rateLimitedRetryAfterMs && output.rateLimitedRetryAfterMs > 0) {
          this.state.errorBanner = translate(
            this.state.resolvedLocale,
            'rateLimitedBanner',
            Math.max(1, Math.ceil(output.rateLimitedRetryAfterMs / 1000))
          )
        } else if (output.conflict) {
          this.state.errorBanner = translate(this.state.resolvedLocale, 'conflictBanner')
        }
      }
      if (output.remoteErrors) {
        for (const err of output.remoteErrors) {
          this.state.remoteActionErrorByMachine[err.machineId] = {
            stage: 'probe',
            kind: 'remote_error',
            code: err.code
          }
        }
      }
      this.applyServerState(output.state)
    } catch (error) {
      this.state.busyProbe = false
      if (!isAuto) {
        const info = extractErrorMessage(error)
        this.state.errorBanner =
          info.code === 'conflict'
            ? translate(this.state.resolvedLocale, 'conflictBanner')
            : translate(this.state.resolvedLocale, 'loadError', info.message)
      }
      this.render()
    } finally {
      this.scheduleAutoRefresh()
    }
  }

  private async enableAndProbeRemote(machineId: string): Promise<void> {
    if (
      this.activeRemoteOps.has(machineId) ||
      this.state.busyProbe ||
      this.state.busyRemoteMachineId !== null ||
      !this.state.data
    ) {
      return
    }
    const machine = this.state.data.machines.find((m) => m.id === machineId)
    if (
      !machine ||
      machine.kind !== 'paired-runtime' ||
      machine.connected === false ||
      machine.capability.code === 'remote-windows-unsupported'
    ) {
      return
    }

    this.clearAutoRefreshTimer()
    this.activeRemoteOps.add(machineId)
    this.state.busyRemoteMachineId = machineId
    this.state.errorBanner = null
    delete this.state.remoteActionErrorByMachine[machineId]

    const alreadyEnabled = this.state.data.settings.enabledRemoteProbeMachineIds.includes(machineId)
    this.state.remoteActionPhaseByMachine[machineId] = alreadyEnabled ? 'probing' : 'enabling'
    this.render()

    try {
      if (!alreadyEnabled) {
        const nextList = [...this.state.data.settings.enabledRemoteProbeMachineIds, machineId]
        let updated: MonitorStatePayload
        try {
          updated = await this.bridge.updateSettings({
            enabledRemoteProbeMachineIds: nextList
          })
        } catch {
          if (this.activeRemoteOps.has(machineId)) {
            this.state.remoteActionErrorByMachine[machineId] = {
              stage: 'enable',
              kind: 'settings_failed'
            }
          }
          return
        }

        if (!this.activeRemoteOps.has(machineId)) {
          return
        }
        this.state.remoteActionPhaseByMachine[machineId] = 'probing'
        this.applyServerState(updated)
      }

      await this.executeSingleRemoteProbe(machineId)
    } finally {
      this.activeRemoteOps.delete(machineId)
      delete this.state.remoteActionPhaseByMachine[machineId]
      if (this.state.busyRemoteMachineId === machineId) {
        this.state.busyRemoteMachineId = null
      }
      this.render()
      this.restorePostRemoteActionFocus(machineId)
      this.scheduleAutoRefresh()
    }
  }

  private async runSingleRemoteProbe(machineId: string): Promise<void> {
    if (
      this.activeRemoteOps.has(machineId) ||
      this.state.busyProbe ||
      this.state.busyRemoteMachineId !== null
    ) {
      return
    }
    this.clearAutoRefreshTimer()
    this.activeRemoteOps.add(machineId)
    this.state.busyRemoteMachineId = machineId
    this.state.remoteActionPhaseByMachine[machineId] = 'probing'
    delete this.state.remoteActionErrorByMachine[machineId]
    this.state.errorBanner = null
    this.render()

    try {
      await this.executeSingleRemoteProbe(machineId)
    } finally {
      this.activeRemoteOps.delete(machineId)
      delete this.state.remoteActionPhaseByMachine[machineId]
      if (this.state.busyRemoteMachineId === machineId) {
        this.state.busyRemoteMachineId = null
      }
      this.render()
      this.restorePostRemoteActionFocus(machineId)
      this.scheduleAutoRefresh()
    }
  }

  private async executeSingleRemoteProbe(machineId: string): Promise<void> {
    try {
      const output = await this.bridge.probeServices({ machineId })
      // User revoked this host while probing -> do not record error or stale phase
      if (
        !this.activeRemoteOps.has(machineId) ||
        !output.state.settings.enabledRemoteProbeMachineIds.includes(machineId)
      ) {
        delete this.state.remoteActionErrorByMachine[machineId]
        this.applyServerState(output.state)
        return
      }

      if (output.rateLimitedRetryAfterMs && output.rateLimitedRetryAfterMs > 0) {
        this.state.remoteActionErrorByMachine[machineId] = {
          stage: 'probe',
          kind: 'rate_limited',
          retryAfterSec: Math.max(1, Math.ceil(output.rateLimitedRetryAfterMs / 1000))
        }
      } else if (output.conflict) {
        this.state.remoteActionErrorByMachine[machineId] = {
          stage: 'probe',
          kind: 'conflict'
        }
      } else if (output.cancelled) {
        this.state.remoteActionErrorByMachine[machineId] = {
          stage: 'probe',
          kind: 'cancelled'
        }
      } else if (output.remoteErrors && output.remoteErrors.length > 0) {
        const matched =
          output.remoteErrors.find((item) => item.machineId === machineId) ??
          output.remoteErrors[0]!
        this.state.remoteActionErrorByMachine[machineId] = {
          stage: 'probe',
          kind: 'remote_error',
          code: matched.code
        }
      } else if (output.state.remoteErrorsByMachine[machineId]) {
        this.state.remoteActionErrorByMachine[machineId] = {
          stage: 'probe',
          kind: 'remote_error',
          code: output.state.remoteErrorsByMachine[machineId]!.code
        }
      } else {
        delete this.state.remoteActionErrorByMachine[machineId]
      }
      this.applyServerState(output.state)
    } catch (error) {
      if (!this.activeRemoteOps.has(machineId)) {
        return
      }
      const info = extractErrorMessage(error)
      this.state.remoteActionErrorByMachine[machineId] =
        info.code === 'conflict'
          ? { stage: 'probe', kind: 'conflict' }
          : { stage: 'probe', kind: 'failed', detail: info.message }
    }
  }

  private async runEgressLookup(machineId: string, silent: boolean): Promise<void> {
    if (this.state.busyEgress) {
      return
    }
    this.state.busyEgress = true
    if (!silent) {
      this.state.errorBanner = null
    }
    this.render()

    try {
      const output = await this.bridge.lookupEgress({ machineId })
      this.state.busyEgress = false
      if (!silent) {
        if (output.rateLimitedRetryAfterMs && output.rateLimitedRetryAfterMs > 0) {
          this.state.errorBanner = translate(
            this.state.resolvedLocale,
            'rateLimitedBanner',
            Math.max(1, Math.ceil(output.rateLimitedRetryAfterMs / 1000))
          )
        } else if (output.conflict) {
          this.state.errorBanner = translate(this.state.resolvedLocale, 'conflictBanner')
        }
      }
      this.applyServerState(output.state)
    } catch (error) {
      this.state.busyEgress = false
      if (!silent) {
        const info = extractErrorMessage(error)
        this.state.errorBanner = translate(this.state.resolvedLocale, 'loadError', info.message)
      }
      this.render()
    }
  }

  private render(): void {
    this.hideTooltip()
    const savedFocus = captureFocus(this.root)
    const nowMs = Date.now()
    const headerHtml = renderHeader(this.state)
    if (this.state.loadError) {
      this.root.innerHTML = `${headerHtml}<main><div class="banner-error" role="alert">${escapeHtml(this.state.loadError)}</div></main>`
      restoreFocus(this.root, savedFocus)
      return
    }
    const { html: toolbarHtml } = renderToolbar(this.state, this.remainingBatchCooldownMs(), nowMs)
    const tableHtml = this.state.data
      ? renderComparisonTable(this.state.data, this.state, this.remainingEgressCooldownMs(), nowMs)
      : `<p class="loading-text">${escapeHtml(translate(this.state.resolvedLocale, 'testingEllipsis'))}</p>`

    this.root.innerHTML = `${headerHtml}<main>${toolbarHtml}${tableHtml}</main>`
    restoreFocus(this.root, savedFocus)
  }
}

export function mountNetCheckApp(): void {
  const root = document.getElementById('app')
  if (!root) {
    return
  }
  try {
    const bridge = createOrcaBridge()
    new NetCheckApp(root, bridge)
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    root.innerHTML = `<main><div class="banner-error" role="alert">${escapeHtml(msg)}</div></main>`
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => mountNetCheckApp(), { once: true })
  } else {
    mountNetCheckApp()
  }
}
