import type { AppearanceSetting, ResolvedTheme } from '../shared/types'

export function resolveTheme(
  setting: AppearanceSetting,
  hostTheme: ResolvedTheme | null,
  prefersDark: boolean
): ResolvedTheme {
  if (setting === 'light' || setting === 'dark') {
    return setting
  }
  if (hostTheme) {
    return hostTheme
  }
  return prefersDark ? 'dark' : 'light'
}

export function applyThemeMode(mode: ResolvedTheme, isManualOverride = false): void {
  if (typeof document === 'undefined') {
    return
  }
  document.documentElement.dataset.mode = mode
  document.documentElement.dataset.themeOverride = isManualOverride ? 'true' : 'false'
}
