import type { ServiceTargetId } from '../shared/services'
import type {
  AppearanceSetting,
  AutoRefreshIntervalMinutes,
  LanguageSetting,
  MonitorStatePayload,
  RemoteProbeErrorCode,
  ResolvedLocale,
  ResolvedTheme
} from '../shared/types'

export type RemoteActionPhase = 'enabling' | 'probing'

export type RemoteInlineError =
  | { stage: 'enable'; kind: 'settings_failed' }
  | { stage: 'probe'; kind: 'remote_error'; code: RemoteProbeErrorCode }
  | { stage: 'probe'; kind: 'rate_limited'; retryAfterSec: number }
  | { stage: 'probe'; kind: 'conflict' }
  | { stage: 'probe'; kind: 'cancelled' }
  | { stage: 'probe'; kind: 'failed'; detail?: string }

export type UiState = {
  data: MonitorStatePayload | null
  hostLocale: string | null
  hostTheme: ResolvedTheme | null
  language: LanguageSetting
  appearance: AppearanceSetting
  autoRefreshIntervalMinutes: AutoRefreshIntervalMinutes
  resolvedLocale: ResolvedLocale
  resolvedTheme: ResolvedTheme
  narrow: boolean
  focusService: ServiceTargetId
  openedMachineId: string | null
  proofOpenByMachine: Record<string, boolean>
  settingsOpen: boolean
  busyProbe: boolean
  busyRemoteMachineId: string | null
  remoteActionPhaseByMachine: Record<string, RemoteActionPhase>
  remoteActionErrorByMachine: Record<string, RemoteInlineError>
  busyEgress: boolean
  errorBanner: string | null
  loadError: string | null
}

export function createInitialUiState(input: {
  hostLocale: string | null
  hostTheme: ResolvedTheme | null
  narrow: boolean
}): UiState {
  const initialLocale: ResolvedLocale = /^zh(?:-|$)/i.test(input.hostLocale ?? '') ? 'zh-CN' : 'en'
  const initialTheme: ResolvedTheme = input.hostTheme ?? 'light'
  return {
    data: null,
    hostLocale: input.hostLocale,
    hostTheme: input.hostTheme,
    language: 'auto',
    appearance: 'auto',
    autoRefreshIntervalMinutes: 0,
    resolvedLocale: initialLocale,
    resolvedTheme: initialTheme,
    narrow: input.narrow,
    focusService: 'github',
    openedMachineId: null,
    proofOpenByMachine: {},
    settingsOpen: false,
    busyProbe: false,
    busyRemoteMachineId: null,
    remoteActionPhaseByMachine: {},
    remoteActionErrorByMachine: {},
    busyEgress: false,
    errorBanner: null,
    loadError: null
  }
}
