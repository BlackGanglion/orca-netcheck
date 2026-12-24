import type { Disposable } from 'orca/host'
import type { OrcaFrameApi } from 'orca/frame'
import '../shared/protocol'
import type {
  LookupEgressInput,
  LookupEgressOutput,
  MonitorStatePayload,
  ProbeServicesInput,
  ProbeServicesOutput,
  ResolvedTheme,
  UpdateSettingsInput
} from '../shared/types'

export type NetCheckBridge = {
  getHostLocale(): string | null
  getInitialTheme(): ResolvedTheme | null
  onThemeChange(handler: (scheme: ResolvedTheme) => void): Disposable
  onStateUpdated(handler: (state: MonitorStatePayload) => void): Disposable
  getState(input?: { refreshHosts?: boolean }): Promise<MonitorStatePayload>
  probeServices(input: ProbeServicesInput): Promise<ProbeServicesOutput>
  lookupEgress(input: LookupEgressInput): Promise<LookupEgressOutput>
  updateSettings(input: UpdateSettingsInput): Promise<MonitorStatePayload>
}

declare global {
  interface Window {
    orca?: OrcaFrameApi
    __NETCHECK_BRIDGE__?: NetCheckBridge
  }
}

function detectDocumentTheme(): ResolvedTheme | null {
  if (typeof document === 'undefined') {
    return null
  }
  const root = document.documentElement
  if (root.classList.contains('dark')) {
    return 'dark'
  }
  if (root.classList.contains('light')) {
    return 'light'
  }
  return null
}

export function createOrcaBridge(): NetCheckBridge {
  if (typeof window !== 'undefined' && window.__NETCHECK_BRIDGE__) {
    return window.__NETCHECK_BRIDGE__
  }

  const orcaApi = typeof window !== 'undefined' ? window.orca : undefined

  if (!orcaApi) {
    throw new Error('window.orca bridge is not available in this context')
  }

  return {
    getHostLocale(): string | null {
      return typeof orcaApi.locale === 'string' && orcaApi.locale.length > 0
        ? orcaApi.locale
        : typeof navigator !== 'undefined'
          ? navigator.language
          : null
    },
    getInitialTheme(): ResolvedTheme | null {
      return detectDocumentTheme()
    },
    onThemeChange(handler: (scheme: ResolvedTheme) => void): Disposable {
      return orcaApi.on('theme', ({ colorScheme }) => {
        handler(colorScheme === 'dark' ? 'dark' : 'light')
      })
    },
    onStateUpdated(handler: (state: MonitorStatePayload) => void): Disposable {
      return orcaApi.plugin.on('netcheck.stateUpdated', handler)
    },
    getState(input?: { refreshHosts?: boolean }): Promise<MonitorStatePayload> {
      return orcaApi.plugin.request('netcheck.getState', input, { timeoutMs: 15_000 })
    },
    probeServices(input: ProbeServicesInput): Promise<ProbeServicesOutput> {
      // 115 s fits within Orca's 120 s plugin.request cap and covers max 5 samples x 10 s x 2 rounds
      return orcaApi.plugin.request('netcheck.probeServices', input, { timeoutMs: 115_000 })
    },
    lookupEgress(input: LookupEgressInput): Promise<LookupEgressOutput> {
      return orcaApi.plugin.request('netcheck.lookupEgress', input, { timeoutMs: 15_000 })
    },
    updateSettings(input: UpdateSettingsInput): Promise<MonitorStatePayload> {
      return orcaApi.plugin.request('netcheck.updateSettings', input, { timeoutMs: 10_000 })
    }
  }
}
