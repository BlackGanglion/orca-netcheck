import type {
  LookupEgressInput,
  LookupEgressOutput,
  MonitorStatePayload,
  ProbeServicesInput,
  ProbeServicesOutput,
  UpdateSettingsInput
} from './types'

declare module 'orca' {
  interface PluginRequests {
    'netcheck.getState': {
      input: { refreshHosts?: boolean } | undefined
      output: MonitorStatePayload
    }
    'netcheck.probeServices': {
      input: ProbeServicesInput
      output: ProbeServicesOutput
    }
    'netcheck.lookupEgress': {
      input: LookupEgressInput
      output: LookupEgressOutput
    }
    'netcheck.updateSettings': {
      input: UpdateSettingsInput
      output: MonitorStatePayload
    }
  }

  interface PluginPanelEvents {
    'netcheck.stateUpdated': MonitorStatePayload
  }
}
