import { translate } from '../../i18n/locales'
import type { NetworkStatusKind } from '../../shared/types'
import { escapeHtml, renderIcon } from '../icons'
import type { UiState } from '../state'

function localStatusLabel(state: UiState): string {
  const status: NetworkStatusKind = state.data?.localNetwork.status ?? 'unavailable'
  switch (status) {
    case 'online':
      return translate(state.resolvedLocale, 'netStatusOnline')
    case 'tailscale-only':
      return translate(state.resolvedLocale, 'netStatusTailscaleOnly')
    case 'offline':
      return translate(state.resolvedLocale, 'netStatusOffline')
    default:
      return translate(state.resolvedLocale, 'netStatusUnavailable')
  }
}

export function renderHeader(state: UiState): string {
  const locale = state.resolvedLocale
  const statusKind = state.data?.localNetwork.status ?? 'unavailable'
  const egressEnabled = state.data?.settings.enablePublicEgressLookup ?? true
  const settingsLabel = translate(locale, 'settingsBtn')

  const popoverHtml = state.settingsOpen
    ? `
      <div
        id="netcheck-settings-popover"
        class="settings-popover"
        role="dialog"
        aria-label="${escapeHtml(translate(locale, 'settingsTitle'))}"
        data-testid="settings-popover"
      >
        <div class="settings-title">${escapeHtml(translate(locale, 'settingsTitle'))}</div>
        <label class="settings-row" for="netcheck-language">
          <span>${escapeHtml(translate(locale, 'language'))}</span>
          <select
            id="netcheck-language"
            data-action="language"
            aria-label="${escapeHtml(translate(locale, 'language'))}"
          >
            <option value="auto"${state.language === 'auto' ? ' selected' : ''}>${escapeHtml(translate(locale, 'auto'))}</option>
            <option value="zh-CN"${state.language === 'zh-CN' ? ' selected' : ''}>${escapeHtml(translate(locale, 'zhLabel'))}</option>
            <option value="en"${state.language === 'en' ? ' selected' : ''}>${escapeHtml(translate(locale, 'enLabel'))}</option>
          </select>
        </label>
        <label class="settings-row" for="netcheck-appearance">
          <span>${escapeHtml(translate(locale, 'appearance'))}</span>
          <select
            id="netcheck-appearance"
            data-action="appearance"
            aria-label="${escapeHtml(translate(locale, 'appearance'))}"
          >
            <option value="auto"${state.appearance === 'auto' ? ' selected' : ''}>${escapeHtml(translate(locale, 'system'))}</option>
            <option value="light"${state.appearance === 'light' ? ' selected' : ''}>${escapeHtml(translate(locale, 'light'))}</option>
            <option value="dark"${state.appearance === 'dark' ? ' selected' : ''}>${escapeHtml(translate(locale, 'dark'))}</option>
          </select>
        </label>
        <div class="settings-row settings-row-egress">
          <label for="netcheck-auto-refresh">${escapeHtml(translate(locale, 'autoRefreshLabel'))}</label>
          <select
            id="netcheck-auto-refresh"
            data-action="auto-refresh"
            aria-label="${escapeHtml(translate(locale, 'autoRefreshLabel'))}"
          >
            <option value="0"${state.autoRefreshIntervalMinutes === 0 ? ' selected' : ''}>${escapeHtml(translate(locale, 'autoRefreshOff'))}</option>
            <option value="5"${state.autoRefreshIntervalMinutes === 5 ? ' selected' : ''}>${escapeHtml(translate(locale, 'autoRefreshMin', 5))}</option>
            <option value="15"${state.autoRefreshIntervalMinutes === 15 ? ' selected' : ''}>${escapeHtml(translate(locale, 'autoRefreshMin', 15))}</option>
            <option value="30"${state.autoRefreshIntervalMinutes === 30 ? ' selected' : ''}>${escapeHtml(translate(locale, 'autoRefreshMin', 30))}</option>
          </select>
        </div>
        <p class="settings-note">${escapeHtml(translate(locale, 'autoRefreshNote'))}</p>
        <div class="settings-row settings-row-egress">
          <span>${escapeHtml(translate(locale, 'egressSettingLabel'))}</span>
          <button
            type="button"
            id="netcheck-settings-egress-toggle"
            class="btn-secondary"
            data-action="toggle-egress"
            data-enabled="${egressEnabled ? 'true' : 'false'}"
          >
            ${escapeHtml(translate(locale, egressEnabled ? 'egressDisableBtn' : 'egressEnableBtn'))}
          </button>
        </div>
        <p class="settings-note">${escapeHtml(translate(locale, 'egressProvidersBrief'))}</p>
      </div>
    `
    : ''

  return `
    <header class="topbar">
      <strong class="flex brand">
        ${renderIcon('wifi')}
        <span>${escapeHtml(translate(locale, 'brand'))}</span>
      </strong>
      <div class="flex controls">
        <span class="status-pill status-${escapeHtml(statusKind)}" data-testid="local-net-status">
          ${escapeHtml(localStatusLabel(state))}
        </span>
        <div class="settings-anchor">
          <button
            type="button"
            id="netcheck-settings-btn"
            class="settings-trigger${state.settingsOpen ? ' open' : ''}"
            data-action="toggle-settings"
            aria-label="${escapeHtml(settingsLabel)}"
            aria-expanded="${state.settingsOpen ? 'true' : 'false'}"
            aria-controls="netcheck-settings-popover"
            title="${escapeHtml(settingsLabel)}"
          >
            ${renderIcon('settings')}
            <span class="settings-trigger-label">${escapeHtml(settingsLabel)}</span>
          </button>
          ${popoverHtml}
        </div>
      </div>
    </header>
  `
}
