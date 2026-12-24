import type { Disposable } from 'orca/host'
import type { OrcaWorkerApi } from 'orca/worker'
import '../shared/protocol'
import { discoverMachines } from './host-adapter.ts'
import { MonitorService } from './monitor-service.ts'

let activeService: MonitorService | null = null
const disposables: Disposable[] = []

function disposeAll(): void {
  while (disposables.length > 0) {
    const item = disposables.pop()
    try {
      item?.dispose()
    } catch {
      // Ignore cleanup errors during worker shutdown
    }
  }
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  disposeAll()
  activeService?.cancelAll()

  const service = new MonitorService({
    discoverHosts: ({
      enableTailscaleStatus,
      enabledRemoteProbeMachineIds,
      remoteNetworksByMachine
    }) =>
      discoverMachines(orca, {
        enableTailscaleStatus,
        enabledRemoteProbeMachineIds,
        remoteNetworksByMachine
      }),
    storage: orca.storage,
    settings: orca.settings,
    onStateChanged: (state) => {
      try {
        orca.panels.post('netcheck.stateUpdated', state)
      } catch {
        // Ignore fire-and-forget post drops when no panel is open
      }
    }
  })
  activeService = service

  disposables.push(
    orca.panels.handle('netcheck.getState', async (input) => {
      return service.getState({ refreshHosts: input?.refreshHosts === true })
    }),
    orca.panels.handle('netcheck.probeServices', async (input, { signal }) => {
      return service.probeServices(input.machineId, input.targetIds, signal)
    }),
    orca.panels.handle('netcheck.lookupEgress', async (input, { signal }) => {
      return service.lookupEgress(input.machineId, signal)
    }),
    orca.panels.handle('netcheck.updateSettings', async (input) => {
      return service.updateSettings(input)
    }),
    orca.settings.onDidChange(() => {
      void service.reloadSettingsFromHost().catch(() => undefined)
    })
  )

  orca.log('NetCheck worker activated')
}

export async function deactivate(): Promise<void> {
  const service = activeService
  activeService = null
  disposeAll()
  if (service) {
    // Wait for in-flight remote terminal cleanup within Orca's 2 s deactivation budget
    await service.shutdown(1750)
  }
}
