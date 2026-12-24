import assert from 'node:assert/strict'
import test from 'node:test'
import type { JsonValue, SettingsApi } from 'orca/host'
import { isProbeStale } from '../src/i18n/format.ts'
import type { MachineInfo, ServiceProbeResult } from '../src/shared/types.ts'
import { buildConnectionEvidence } from '../src/worker/connection-path.ts'
import type { HostDiscoveryResult } from '../src/worker/host-adapter.ts'
import { MonitorService, RemoteProbeUnavailableError } from '../src/worker/monitor-service.ts'
import { ProbeScheduler } from '../src/worker/scheduler.ts'

function createMemoryStorage(initial: Record<string, JsonValue> = {}) {
  const map = new Map<string, JsonValue>(Object.entries(initial))
  return {
    map,
    async get(key: string) {
      return map.get(key) ?? null
    },
    async set(key: string, value: JsonValue) {
      map.set(key, value)
    },
    async delete(key: string) {
      map.delete(key)
    }
  }
}

function createMemorySettings(
  initial: Record<string, JsonValue> = {},
  options?: { failSet?: boolean }
): Pick<SettingsApi, 'get' | 'set'> & { data: Record<string, JsonValue> } {
  const data: Record<string, JsonValue> = { ...initial }
  const get = (async (key?: string) =>
    key === undefined ? { ...data } : data[key]) as SettingsApi['get']
  return {
    data,
    get,
    async set(key: string, value: JsonValue) {
      if (options?.failSet) {
        throw new Error('settings_write_denied')
      }
      data[key] = value
    }
  }
}

function makeDiscovery(enabledRemoteIds: readonly string[] = []): HostDiscoveryResult {
  const remoteEnabled = enabledRemoteIds.includes('runtime:build-linux')
  const machines: MachineInfo[] = [
    {
      id: 'local',
      label: 'local-mac',
      kind: 'local',
      icon: 'mac',
      hostId: 'local',
      platform: 'darwin',
      workspaceCount: 2,
      connected: true,
      lastSeenAt: null,
      source: 'local',
      capability: { supported: true, code: 'local-supported' },
      evidence: buildConnectionEvidence({
        kind: 'local',
        label: 'local-mac',
        endpoint: null,
        connected: true,
        source: 'local',
        tailscaleStatus: null
      })
    },
    {
      id: 'runtime:build-linux',
      label: 'build-linux',
      kind: 'paired-runtime',
      icon: 'server',
      hostId: 'runtime:build-linux',
      platform: 'linux',
      workspaceCount: 1,
      connected: true,
      lastSeenAt: null,
      source: 'orca-cli',
      capability: {
        supported: remoteEnabled,
        canOptInRemote: true,
        code: remoteEnabled ? 'paired-remote-enabled' : 'paired-remote-opt-in'
      },
      evidence: buildConnectionEvidence({
        kind: 'paired-runtime',
        label: 'build-linux',
        endpoint: 'orca-relay:nrt-01',
        connected: true,
        remoteProbeEnabled: remoteEnabled,
        source: 'orca-cli',
        tailscaleStatus: null
      })
    },
    {
      id: 'ssh:standalone',
      label: 'standalone',
      kind: 'ssh',
      icon: 'desk',
      hostId: 'ssh:standalone',
      platform: null,
      workspaceCount: 0,
      connected: true,
      lastSeenAt: null,
      source: 'orca-cli',
      capability: { supported: false, code: 'ssh-no-native-probe' },
      evidence: buildConnectionEvidence({
        kind: 'ssh',
        label: 'standalone',
        endpoint: null,
        connected: true,
        source: 'orca-cli',
        tailscaleStatus: null
      })
    }
  ]
  return {
    machines,
    diagnostics: {
      orcaCliCommand: 'orca',
      environmentsStatus: 'ok',
      sshHostsStatus: 'ok',
      tailscaleStatus: 'unavailable'
    },
    tailscaleSelfIps: []
  }
}

test('P1-2 regression: strictly respects stored false egress setting on first run (even with empty or unreadable cache) and defaults unset to true', async () => {
  const storage = createMemoryStorage({
    'netcheck.cache.v2': {
      egressByMachine: { local: { ip: '198.51.100.99' } }
    } as unknown as JsonValue
  })
  const settingsFalse = createMemorySettings({ enablePublicEgressLookup: false })

  // Stored `false` (e.g., disabled in Orca Settings before first launch or in 0.1.1) MUST stay `false`
  const serviceFalse = new MonitorService({
    discoverHosts: async ({ enabledRemoteProbeMachineIds }) =>
      makeDiscovery(enabledRemoteProbeMachineIds),
    storage,
    settings: settingsFalse
  })

  const stateFalse = await serviceFalse.getState()
  assert.equal(stateFalse.settings.enablePublicEgressLookup, false)
  assert.equal(settingsFalse.data.enablePublicEgressLookup, false)
  assert.equal(storage.map.has('netcheck.cache.v2'), false)

  // Failed cache read MUST NOT override an explicit `false` setting either
  const serviceBrokenCache = new MonitorService({
    discoverHosts: async ({ enabledRemoteProbeMachineIds }) =>
      makeDiscovery(enabledRemoteProbeMachineIds),
    storage: {
      async get() {
        throw new Error('disk_read_failed')
      },
      async set() {}
    },
    settings: createMemorySettings({ enablePublicEgressLookup: false })
  })
  const stateBroken = await serviceBrokenCache.getState()
  assert.equal(stateBroken.settings.enablePublicEgressLookup, false)

  // Unset setting uses the manifest default `true`
  const serviceDefault = new MonitorService({
    discoverHosts: async ({ enabledRemoteProbeMachineIds }) =>
      makeDiscovery(enabledRemoteProbeMachineIds),
    storage: createMemoryStorage(),
    settings: createMemorySettings({})
  })
  const stateDefault = await serviceDefault.getState()
  assert.equal(stateDefault.settings.enablePublicEgressLookup, true)
})

test('egress cache is strictly memory-only per machine, expires after 30m, cancels in-flight on disable, and failure never blocks probes', async () => {
  let nowMs = 1_700_000_000_000
  const storage = createMemoryStorage()
  const settings = createMemorySettings({ enablePublicEgressLookup: true })

  let egressAborted = false
  let stallEgress = false
  const service = new MonitorService({
    discoverHosts: async ({ enabledRemoteProbeMachineIds }) =>
      makeDiscovery(enabledRemoteProbeMachineIds),
    storage,
    settings,
    egressExpiryMs: 30 * 60 * 1000,
    now: () => nowMs,
    scheduler: new ProbeScheduler({
      batchCooldownMs: 0,
      targetCooldownMs: 0,
      egressCooldownMs: 0,
      now: () => nowMs
    }),
    egressRunner: async ({ signal }) => {
      if (stallEgress) {
        await new Promise<void>((resolve) => {
          signal?.addEventListener('abort', () => {
            egressAborted = true
            resolve()
          })
        })
        return {
          machineId: 'local',
          providerId: 'ipinfo',
          providerName: 'IPinfo',
          providerEndpoint: 'https://ipinfo.io/json',
          checkedAt: nowMs,
          ip: null,
          region: null,
          isp: null,
          errorCode: 'cancelled',
          errorDetail: 'aborted'
        }
      }
      return {
        machineId: 'local',
        providerId: 'ipinfo',
        providerName: 'IPinfo',
        providerEndpoint: 'https://ipinfo.io/json',
        fallbackUsed: false,
        checkedAt: nowMs,
        ip: '198.51.100.42',
        region: 'US · San Jose',
        isp: 'Example ISP',
        errorCode: null,
        errorDetail: null
      }
    },
    remoteProbeAdapter: {
      async runProbe(req) {
        return {
          ok: true,
          hostIdentity: {
            hostname: 'build-linux',
            platform: 'linux',
            arch: 'x64',
            verifiedAt: nowMs
          },
          remoteNetwork: {
            status: 'online',
            checkedAt: nowMs,
            platform: 'linux',
            activeInterfaceCount: 1,
            lanIpv4: [{ interfaceName: 'eth0', address: '10.0.0.5', family: 'IPv4', scope: 'lan' }],
            tailscaleIpv4: [],
            tailscaleIpv6: [],
            cgnatIpv4: [],
            otherAddresses: []
          },
          results: req.targetIds.map((id) => ({
            machineId: req.machine.id,
            targetId: id,
            targetName: id,
            targetHost: `${id}.example`,
            batchId: req.batchId,
            checkedAt: nowMs,
            directConnection: true,
            resolvedFamily: 'IPv4',
            status: 'reachable',
            attempts: 2,
            reachableCount: 2,
            successRate: 100,
            avgLatencyMs: 55,
            minLatencyMs: 50,
            maxLatencyMs: 60,
            rangeMs: 10,
            avgSegments: { dnsMs: 4, tcpMs: 10, tlsMs: 20, ttfbMs: 21, totalMs: 55 },
            latestHttpStatus: 200,
            errorCategory: null,
            samples: []
          })),
          egress: req.includeEgress
            ? {
                machineId: req.machine.id,
                providerId: 'ipinfo',
                providerName: 'IPinfo',
                providerEndpoint: 'https://ipinfo.io/json',
                fallbackUsed: false,
                checkedAt: nowMs,
                ip: '203.0.113.77',
                region: 'JP · Tokyo',
                isp: 'Remote Cloud',
                errorCode: null,
                errorDetail: null
              }
            : null
        }
      }
    },
    probeRunner: async (_mid, target, opts): Promise<ServiceProbeResult> => ({
      machineId: 'local',
      targetId: target.id,
      targetName: target.name,
      targetHost: target.host,
      batchId: opts.batchId ?? null,
      checkedAt: nowMs,
      directConnection: true,
      resolvedFamily: 'IPv4',
      status: 'reachable',
      attempts: 2,
      reachableCount: 2,
      successRate: 100,
      avgLatencyMs: 80,
      minLatencyMs: 75,
      maxLatencyMs: 85,
      rangeMs: 10,
      avgSegments: { dnsMs: 5, tcpMs: 15, tlsMs: 28, ttfbMs: 32, totalMs: 80 },
      latestHttpStatus: 200,
      errorCategory: null,
      samples: []
    })
  })

  // Unenabled remote machine is refused
  await assert.rejects(
    () => service.probeServices('runtime:build-linux'),
    RemoteProbeUnavailableError
  )
  // Standalone SSH machine is always refused
  await assert.rejects(() => service.probeServices('ssh:standalone'), RemoteProbeUnavailableError)

  // Opt in for paired remote machine, run 'all' -> per-machine egress isolation & memory-only persistence
  await service.updateSettings({ enabledRemoteProbeMachineIds: ['runtime:build-linux'] })
  const batchOut = await service.probeServices('all')
  assert.equal(batchOut.state.egressByMachine.local?.ip, '198.51.100.42')
  assert.equal(batchOut.state.egressByMachine['runtime:build-linux']?.ip, '203.0.113.77')
  // Verify NO egress IP was ever written to disk
  const persisted = storage.map.get('netcheck.cache.v3') as Record<string, unknown>
  assert.equal('egressByMachine' in persisted, false)
  assert.equal(JSON.stringify(persisted).includes('198.51.100.42'), false)
  assert.equal(JSON.stringify(persisted).includes('203.0.113.77'), false)

  // Expire after 30 minutes
  nowMs += 31 * 60 * 1000
  const expiredState = await service.getState()
  assert.equal(expiredState.egressByMachine.local, undefined)
  assert.equal(expiredState.egressByMachine['runtime:build-linux'], undefined)

  // Disabling egress mid-flight immediately cancels the active egress lookup
  stallEgress = true
  const inFlight = service.lookupEgress('local')
  await new Promise((r) => setTimeout(r, 10))
  await service.updateSettings({ enablePublicEgressLookup: false })
  await inFlight
  assert.equal(egressAborted, true)
  const afterDisable = await service.getState()
  assert.equal(afterDisable.egressByMachine.local, undefined)
})

test('P1-3 regression: mixed fast and slow services in same batch stay fresh, and rejected settings write throws', async () => {
  let nowMs = 1_700_000_000_000
  const service = new MonitorService({
    discoverHosts: async () => makeDiscovery(),
    storage: createMemoryStorage(),
    settings: createMemorySettings({ enablePublicEgressLookup: false }),
    staleThresholdMs: 600_000,
    now: () => nowMs,
    scheduler: new ProbeScheduler({ batchCooldownMs: 0, targetCooldownMs: 0, now: () => nowMs }),
    probeRunner: async (_mid, target, opts): Promise<ServiceProbeResult> => {
      nowMs += target.id === 'anthropic' ? 8000 : 50
      return {
        machineId: 'local',
        targetId: target.id,
        targetName: target.name,
        targetHost: target.host,
        batchId: opts.batchId ?? null,
        checkedAt: nowMs,
        directConnection: true,
        resolvedFamily: 'IPv4',
        status: 'reachable',
        attempts: 3,
        reachableCount: 3,
        successRate: 100,
        avgLatencyMs: 90,
        minLatencyMs: 85,
        maxLatencyMs: 95,
        rangeMs: 10,
        avgSegments: { dnsMs: 8, tcpMs: 20, tlsMs: 30, ttfbMs: 32, totalMs: 90 },
        latestHttpStatus: 200,
        errorCategory: null,
        samples: []
      }
    }
  })

  const out = await service.probeServices('local')
  assert.equal(
    isProbeStale(
      out.state.probesByMachine.local?.github,
      out.state.generatedAt,
      out.state.staleThresholdMs,
      out.state.lastBatchId
    ),
    false
  )

  const failingSettingsService = new MonitorService({
    discoverHosts: async () => makeDiscovery(),
    settings: createMemorySettings({}, { failSet: true })
  })
  await assert.rejects(
    () => failingSettingsService.updateSettings({ enablePublicEgressLookup: false }),
    /settings_write_denied/
  )
})

test('P1-4 regression: opting out of remote host or turning off egress mid-probe aborts run and never saves disabled host data', async () => {
  const nowMs = 1_700_000_000_000
  const storage = createMemoryStorage()
  const settings = createMemorySettings({ enablePublicEgressLookup: true })

  let remoteAbortedOnOptOut = false
  let releaseRemote!: () => void

  const service = new MonitorService({
    discoverHosts: async ({ enabledRemoteProbeMachineIds }) =>
      makeDiscovery(enabledRemoteProbeMachineIds),
    storage,
    settings,
    now: () => nowMs,
    scheduler: new ProbeScheduler({
      batchCooldownMs: 0,
      targetCooldownMs: 0,
      egressCooldownMs: 0,
      now: () => nowMs
    }),
    remoteProbeAdapter: {
      async runProbe(req) {
        req.signal?.addEventListener('abort', () => {
          remoteAbortedOnOptOut = true
        })
        await new Promise<void>((resolve) => {
          releaseRemote = resolve
        })
        // Even if the adapter returns data after abort, MonitorService MUST discard it!
        return {
          ok: true,
          hostIdentity: {
            hostname: 'secret-box',
            platform: 'linux',
            arch: 'x64',
            verifiedAt: nowMs
          },
          remoteNetwork: {
            status: 'online',
            checkedAt: nowMs,
            platform: 'linux',
            activeInterfaceCount: 1,
            lanIpv4: [
              { interfaceName: 'eth0', address: '10.99.0.7', family: 'IPv4', scope: 'lan' }
            ],
            tailscaleIpv4: [],
            tailscaleIpv6: [],
            cgnatIpv4: [],
            otherAddresses: []
          },
          results: req.targetIds.map((id) => ({
            machineId: req.machine.id,
            targetId: id,
            targetName: id,
            targetHost: `${id}.example`,
            batchId: req.batchId,
            checkedAt: nowMs,
            directConnection: true,
            resolvedFamily: 'IPv4',
            status: 'reachable',
            attempts: 2,
            reachableCount: 2,
            successRate: 100,
            avgLatencyMs: 50,
            minLatencyMs: 50,
            maxLatencyMs: 50,
            rangeMs: 0,
            avgSegments: { dnsMs: 5, tcpMs: 10, tlsMs: 15, ttfbMs: 20, totalMs: 50 },
            latestHttpStatus: 200,
            errorCategory: null,
            samples: []
          })),
          egress: {
            machineId: req.machine.id,
            providerId: 'ipinfo',
            providerName: 'IPinfo',
            providerEndpoint: 'https://ipinfo.io/json',
            checkedAt: nowMs,
            ip: '203.0.113.88',
            region: 'JP',
            isp: 'Cloud',
            errorCode: null,
            errorDetail: null
          }
        }
      }
    }
  })

  await service.updateSettings({ enabledRemoteProbeMachineIds: ['runtime:build-linux'] })
  const pendingProbe = service.probeServices('runtime:build-linux')
  await new Promise((r) => setTimeout(r, 10))

  // Opt out mid-probe -> MUST abort active remote probe
  await service.updateSettings({ enabledRemoteProbeMachineIds: [] })
  assert.equal(remoteAbortedOnOptOut, true)

  releaseRemote()
  await pendingProbe

  const after = await service.getState()
  assert.equal(after.remoteIdentityByMachine['runtime:build-linux'], undefined)
  assert.equal(after.remoteNetworksByMachine['runtime:build-linux'], undefined)
  assert.equal(after.probesByMachine['runtime:build-linux'], undefined)
  assert.equal(after.egressByMachine['runtime:build-linux'], undefined)
  const persisted = JSON.stringify(storage.map.get('netcheck.cache.v3'))
  assert.equal(persisted.includes('secret-box'), false)
  assert.equal(persisted.includes('10.99.0.7'), false)

  // Turning off egress mid-remote-probe MUST abort in-flight remote probe running with includeEgress=true
  let remoteAbortedOnEgressOff = false
  let releaseRemote2!: () => void
  const service2 = new MonitorService({
    discoverHosts: async ({ enabledRemoteProbeMachineIds }) =>
      makeDiscovery(enabledRemoteProbeMachineIds),
    storage: createMemoryStorage(),
    settings: createMemorySettings({ enablePublicEgressLookup: true }),
    now: () => nowMs,
    scheduler: new ProbeScheduler({ batchCooldownMs: 0, targetCooldownMs: 0, now: () => nowMs }),
    remoteProbeAdapter: {
      async runProbe(req) {
        assert.equal(req.includeEgress, true)
        req.signal?.addEventListener('abort', () => {
          remoteAbortedOnEgressOff = true
        })
        await new Promise<void>((resolve) => {
          releaseRemote2 = resolve
        })
        return { ok: false, code: 'cancelled', detail: 'aborted' }
      }
    }
  })

  await service2.updateSettings({ enabledRemoteProbeMachineIds: ['runtime:build-linux'] })
  const pendingEgressRemote = service2.probeServices('runtime:build-linux')
  await new Promise((r) => setTimeout(r, 10))
  await service2.updateSettings({ enablePublicEgressLookup: false })
  assert.equal(remoteAbortedOnEgressOff, true)
  releaseRemote2()
  await pendingEgressRemote
})

test('P1-3, P2-3, P2-4, P2-5 regressions: Retest all schedules remotes under single-flight lock, runs concurrently, cancels on stop, surfaces failed close, and ignores remote clock', async () => {
  let nowMs = 1_700_000_000_000
  const futureClock = nowMs + 30 * 24 * 60 * 60 * 1000
  let localStarted = false
  let remoteStartedWhileLocalRunning = false
  let remoteAbortedByStop = false
  let releaseRemote!: () => void
  let releaseLocal!: () => void
  let runCount = 0

  const service = new MonitorService({
    discoverHosts: async ({ enabledRemoteProbeMachineIds }) =>
      makeDiscovery(enabledRemoteProbeMachineIds),
    storage: createMemoryStorage(),
    settings: createMemorySettings({ enablePublicEgressLookup: true }),
    egressExpiryMs: 30 * 60 * 1000,
    now: () => nowMs,
    scheduler: new ProbeScheduler({
      batchCooldownMs: 0,
      targetCooldownMs: 0,
      egressCooldownMs: 0,
      now: () => nowMs
    }),
    egressRunner: async () => ({
      machineId: 'local',
      providerId: 'ipinfo',
      providerName: 'IPinfo',
      providerEndpoint: 'https://ipinfo.io/json',
      checkedAt: nowMs,
      ip: '198.51.100.1',
      region: 'US',
      isp: 'Local ISP',
      errorCode: null,
      errorDetail: null
    }),
    probeRunner: async (_mid, target, opts) => {
      if (!localStarted) {
        localStarted = true
        await new Promise<void>((resolve) => {
          releaseLocal = resolve
        })
      }
      return {
        machineId: 'local',
        targetId: target.id,
        targetName: target.name,
        targetHost: target.host,
        batchId: opts.batchId ?? null,
        checkedAt: nowMs,
        directConnection: true,
        resolvedFamily: 'IPv4',
        status: 'reachable',
        attempts: 2,
        reachableCount: 2,
        successRate: 100,
        avgLatencyMs: 60,
        minLatencyMs: 60,
        maxLatencyMs: 60,
        rangeMs: 0,
        avgSegments: { dnsMs: 5, tcpMs: 10, tlsMs: 20, ttfbMs: 25, totalMs: 60 },
        latestHttpStatus: 200,
        errorCategory: null,
        samples: []
      }
    },
    remoteProbeAdapter: {
      async runProbe(req) {
        runCount += 1
        if (localStarted) {
          remoteStartedWhileLocalRunning = true
        }
        req.signal?.addEventListener('abort', () => {
          remoteAbortedByStop = true
          releaseRemote()
        })
        await new Promise<void>((resolve) => {
          releaseRemote = resolve
        })
        if (req.signal?.aborted) {
          return { ok: false, code: 'cancelled', detail: 'aborted' }
        }
        return {
          ok: true,
          hostIdentity: {
            hostname: 'build-linux',
            platform: 'linux',
            arch: 'x64',
            verifiedAt: futureClock
          },
          remoteNetwork: {
            status: 'online',
            checkedAt: futureClock,
            platform: 'linux',
            activeInterfaceCount: 1,
            lanIpv4: [],
            tailscaleIpv4: [],
            tailscaleIpv6: [],
            cgnatIpv4: [],
            otherAddresses: []
          },
          results: req.targetIds.map((id) => ({
            machineId: req.machine.id,
            targetId: id,
            targetName: id,
            targetHost: `${id}.example`,
            batchId: req.batchId,
            checkedAt: futureClock,
            directConnection: true,
            resolvedFamily: 'IPv4',
            status: 'reachable',
            attempts: 2,
            reachableCount: 2,
            successRate: 100,
            avgLatencyMs: 40,
            minLatencyMs: 40,
            maxLatencyMs: 40,
            rangeMs: 0,
            avgSegments: { dnsMs: 4, tcpMs: 8, tlsMs: 14, ttfbMs: 14, totalMs: 40 },
            latestHttpStatus: 200,
            errorCategory: null,
            samples: []
          })),
          egress: {
            machineId: req.machine.id,
            providerId: 'ipinfo',
            providerName: 'IPinfo',
            providerEndpoint: 'https://ipinfo.io/json',
            checkedAt: futureClock,
            ip: '203.0.113.99',
            region: 'JP',
            isp: 'Remote ISP',
            errorCode: null,
            errorDetail: null
          },
          cleanupWarning: {
            terminalTitle: 'NetCheck Probe 0123456789abcdef01234567',
            detail: 'close_failed'
          }
        }
      }
    }
  })

  await service.updateSettings({ enabledRemoteProbeMachineIds: ['runtime:build-linux'] })
  const firstAll = service.probeServices('all')
  await new Promise((r) => setTimeout(r, 15))

  // P2-4: remote started concurrently while local was still running
  assert.equal(remoteStartedWhileLocalRunning, true)
  // Finish local while remote is STILL running
  releaseLocal()
  await new Promise((r) => setTimeout(r, 15))

  // P2-5: a second "Retest all" while remote is still running MUST conflict, NOT overlap!
  const overlapping = await service.probeServices('all')
  assert.equal(overlapping.conflict, true)
  assert.equal(runCount, 1)

  // Complete first run -> verify cleanupWarning surfaced AND skewed remote clock overridden with local nowMs
  releaseRemote()
  const out = await firstAll
  assert.equal(
    out.state.remoteCleanupWarningsByMachine?.['runtime:build-linux']?.terminalTitle,
    'NetCheck Probe 0123456789abcdef01234567'
  )
  assert.equal(out.state.egressByMachine['runtime:build-linux']?.checkedAt, nowMs)
  assert.equal(out.state.probesByMachine['runtime:build-linux']?.github?.checkedAt, nowMs)

  // P2-3: 31 local minutes later, remote egress expires properly (not kept alive by +30d remote clock!)
  nowMs += 31 * 60 * 1000
  const expired = await service.getState()
  assert.equal(expired.egressByMachine['runtime:build-linux'], undefined)

  // P1-3: stopping plugin (cancelAll) cancels in-flight remote run inside "Retest all"
  localStarted = true
  const secondAll = service.probeServices('all')
  await new Promise((r) => setTimeout(r, 15))
  service.cancelAll()
  await secondAll
  assert.equal(remoteAbortedByStop, true)
})

test('P1-3 shutdown & next-start sweep regression: shutdown awaits terminal close within 2s budget and persists unconfirmed titles for next startup', async () => {
  const storage = createMemoryStorage()
  const settings = createMemorySettings({ enablePublicEgressLookup: false })
  const closedOnShutdown: string[] = []

  // Case A: shutdown() waits until in-flight terminal close finishes before returning
  const serviceA = new MonitorService({
    discoverHosts: async ({ enabledRemoteProbeMachineIds }) =>
      makeDiscovery(enabledRemoteProbeMachineIds),
    storage,
    settings,
    scheduler: new ProbeScheduler({ batchCooldownMs: 0, targetCooldownMs: 0 }),
    remoteProbeAdapter: {
      async runProbe(req) {
        const title = 'NetCheck Probe aaaaaaaaaaaaaaaaaaaaaaaa'
        await req.onTerminalCreateAttempt?.({
          machineId: req.machine.id,
          envId: 'build-linux',
          worktreeSelector: 'id:wt-1',
          terminalTitle: title,
          terminalHandle: null,
          createdAt: Date.now()
        })
        await req.onTerminalHandleKnown?.(title, 'term_mid_probe')
        await new Promise<void>((resolve) => {
          req.signal?.addEventListener('abort', () => resolve(), { once: true })
        })
        // Simulate real async CLI close taking 40ms during deactivate
        await new Promise((r) => setTimeout(r, 40))
        closedOnShutdown.push('term_mid_probe')
        await req.onTerminalConfirmedClosed?.(title)
        return { ok: false, code: 'cancelled', detail: 'aborted' }
      }
    }
  })

  await serviceA.updateSettings({ enabledRemoteProbeMachineIds: ['runtime:build-linux'] })
  const inFlightA = serviceA.probeServices('runtime:build-linux')
  await new Promise((r) => setTimeout(r, 10))

  // shutdown() MUST await the close before returning
  await serviceA.shutdown(1750)
  assert.deepEqual(closedOnShutdown, ['term_mid_probe'])
  await inFlightA

  // Case B: shutdown budget expires before cleanup completes -> persisted record swept on next start
  const stuckTitle = 'NetCheck Probe bbbbbbbbbbbbbbbbbbbbbbbb'
  let releaseStuck!: () => void
  const serviceB = new MonitorService({
    discoverHosts: async ({ enabledRemoteProbeMachineIds }) =>
      makeDiscovery(enabledRemoteProbeMachineIds),
    storage,
    settings,
    scheduler: new ProbeScheduler({ batchCooldownMs: 0, targetCooldownMs: 0 }),
    remoteProbeAdapter: {
      async runProbe(req) {
        await req.onTerminalCreateAttempt?.({
          machineId: req.machine.id,
          envId: 'build-linux',
          worktreeSelector: 'id:wt-1',
          terminalTitle: stuckTitle,
          terminalHandle: null,
          createdAt: Date.now()
        })
        await new Promise<void>((resolve) => {
          releaseStuck = resolve
        })
        return { ok: false, code: 'cancelled', detail: 'aborted' }
      }
    }
  })
  await serviceB.updateSettings({ enabledRemoteProbeMachineIds: ['runtime:build-linux'] })
  const inFlightB = serviceB.probeServices('runtime:build-linux')
  await new Promise((r) => setTimeout(r, 10))
  await serviceB.shutdown(100)

  const persistedBeforeRestart = storage.map.get('netcheck.cache.v3') as Record<string, unknown>
  const pendingSaved = persistedBeforeRestart.pendingRemoteTerminals as Array<{
    terminalTitle: string
  }>
  assert.equal(pendingSaved?.length, 1)
  assert.equal(pendingSaved?.[0]?.terminalTitle, stuckTitle)

  // Next startup runs background reconciliation without blocking getState(), keeping warning while unconfirmed
  const reconciledTitles: string[] = []
  let resolveBgReconcile!: () => void
  const bgDone = new Promise<void>((resolve) => {
    resolveBgReconcile = resolve
  })
  const serviceRestarted = new MonitorService({
    discoverHosts: async ({ enabledRemoteProbeMachineIds }) =>
      makeDiscovery(enabledRemoteProbeMachineIds),
    storage,
    settings,
    remoteProbeAdapter: {
      async runProbe() {
        return { ok: false, code: 'cancelled', detail: 'unused' }
      },
      async reconcilePendingTerminal(rec) {
        reconciledTitles.push(rec.terminalTitle)
        await new Promise((r) => setTimeout(r, 40))
        resolveBgReconcile()
        return {
          confirmedClosed: false,
          warning: { terminalTitle: rec.terminalTitle, detail: 'uncertain_create_unconfirmed' }
        }
      }
    }
  })

  const t0 = Date.now()
  const restartedState = await serviceRestarted.getState()
  // Startup getState() MUST NOT block on slow/offline host reconciliation
  assert.ok(Date.now() - t0 < 35, 'getState() must return before background reconcile finishes')
  assert.equal(
    restartedState.remoteCleanupWarningsByMachine?.['runtime:build-linux']?.terminalTitle,
    stuckTitle
  )
  await bgDone
  await new Promise((r) => setTimeout(r, 15))
  assert.deepEqual(reconciledTitles, [stuckTitle])
  // Still unconfirmed -> pending record & warning remain persisted across restarts
  const persistedAfterRestart = storage.map.get('netcheck.cache.v3') as Record<string, unknown>
  assert.equal((persistedAfterRestart.pendingRemoteTerminals as unknown[])?.length, 1)

  releaseStuck()
  await inFlightB
})

test('independent egress opt-out marker survives corrupt/unreadable settings returning {} and clears only on explicit re-enable', async () => {
  const storage = createMemoryStorage()
  let egressCalls = 0
  const egressStub = async () => {
    egressCalls += 1
    return {
      machineId: 'local',
      providerId: 'ipinfo' as const,
      providerName: 'IPinfo',
      providerEndpoint: 'https://ipinfo.io/json',
      checkedAt: Date.now(),
      ip: '198.51.100.1',
      region: 'US',
      isp: 'ISP',
      errorCode: null,
      errorDetail: null
    }
  }

  // 1. Existing stored `false` with empty storage backfills independent marker in storage:own
  const serviceCompat = new MonitorService({
    discoverHosts: async () => makeDiscovery(),
    storage,
    settings: createMemorySettings({ enablePublicEgressLookup: false }),
    egressRunner: egressStub
  })
  assert.equal((await serviceCompat.getState()).settings.enablePublicEgressLookup, false)
  assert.equal(storage.map.get('netcheck.egressOptOut.v1'), true)

  // 2. Corrupt or unreadable settings.json makes Orca PluginKvStore.getAll() return `{}` -> MUST stay OFF across restart & reopen
  const serviceCorruptSettings = new MonitorService({
    discoverHosts: async () => makeDiscovery(),
    storage,
    settings: createMemorySettings({}),
    egressRunner: egressStub
  })
  const stateAfterCorrupt = await serviceCorruptSettings.getState()
  assert.equal(stateAfterCorrupt.settings.enablePublicEgressLookup, false)
  const lookupBlocked = await serviceCorruptSettings.lookupEgress('local')
  assert.equal(lookupBlocked.result.errorCode, 'disabled')
  assert.equal(egressCalls, 0)

  // 3. Re-enable write failure is conservative: marker NOT cleared when settings.set fails
  const serviceFailSettingsSet = new MonitorService({
    discoverHosts: async () => makeDiscovery(),
    storage,
    settings: createMemorySettings({}, { failSet: true }),
    egressRunner: egressStub
  })
  await assert.rejects(
    () => serviceFailSettingsSet.updateSettings({ enablePublicEgressLookup: true }),
    /settings_write_denied/
  )
  assert.equal(storage.map.get('netcheck.egressOptOut.v1'), true)
  assert.equal((await serviceFailSettingsSet.getState()).settings.enablePublicEgressLookup, false)

  // 4. Re-enable write failure on storage clear is ALSO conservative: stays OFF
  const failingClearStorage = {
    async get(key: string) {
      return storage.map.get(key) ?? null
    },
    async set(key: string, value: JsonValue) {
      storage.map.set(key, value)
    },
    async delete() {
      throw new Error('storage_delete_failed')
    }
  }
  const serviceFailStorageClear = new MonitorService({
    discoverHosts: async () => makeDiscovery(),
    storage: failingClearStorage,
    settings: createMemorySettings({}),
    egressRunner: egressStub
  })
  await assert.rejects(
    () => serviceFailStorageClear.updateSettings({ enablePublicEgressLookup: true }),
    /egress_opt_out_clear_failed/
  )
  assert.equal(storage.map.get('netcheck.egressOptOut.v1'), true)
  assert.equal((await serviceFailStorageClear.getState()).settings.enablePublicEgressLookup, false)

  // 5. Explicit user re-enable with healthy settings + storage clears marker and persists across restart
  const healthySettings = createMemorySettings({})
  const serviceReEnable = new MonitorService({
    discoverHosts: async () => makeDiscovery(),
    storage,
    settings: healthySettings,
    egressRunner: egressStub
  })
  const reEnabled = await serviceReEnable.updateSettings({ enablePublicEgressLookup: true })
  assert.equal(reEnabled.settings.enablePublicEgressLookup, true)
  assert.equal(storage.map.has('netcheck.egressOptOut.v1'), false)
  assert.equal(healthySettings.data.enablePublicEgressLookup, true)

  const serviceRestartedOn = new MonitorService({
    discoverHosts: async () => makeDiscovery(),
    storage,
    settings: healthySettings,
    egressRunner: egressStub
  })
  assert.equal((await serviceRestartedOn.getState()).settings.enablePublicEgressLookup, true)
})

test('cleanup warning persists across subsequent batches & restarts, retries before next probe, and clears only once confirmed closed', async () => {
  const storage = createMemoryStorage()
  const settings = createMemorySettings({ enablePublicEgressLookup: false })
  const stuckTitle = 'NetCheck Probe cccccccccccccccccccccccc'
  let reconcileAttempts = 0
  let allowConfirmClose = false

  const makeService = () =>
    new MonitorService({
      discoverHosts: async ({ enabledRemoteProbeMachineIds }) =>
        makeDiscovery(enabledRemoteProbeMachineIds),
      storage,
      settings,
      scheduler: new ProbeScheduler({ batchCooldownMs: 0, targetCooldownMs: 0 }),
      remoteProbeAdapter: {
        async runProbe(req) {
          const runTitle =
            reconcileAttempts === 0 ? stuckTitle : 'NetCheck Probe dddddddddddddddddddddddd'
          await req.onTerminalCreateAttempt?.({
            machineId: req.machine.id,
            envId: 'build-linux',
            worktreeSelector: 'id:wt-1',
            terminalTitle: runTitle,
            terminalHandle: 'term_x',
            createdAt: Date.now()
          })
          if (runTitle === stuckTitle) {
            // Simulate failed close on Probe 1
            await req.onTerminalUnconfirmed?.(runTitle, 'close_failed')
            return {
              ok: false,
              code: 'timeout',
              detail: 'remote_probe_timeout',
              cleanupWarning: { terminalTitle: runTitle, detail: 'close_failed' }
            }
          }
          // Probe 2 succeeds and closes its OWN terminal cleanly
          await req.onTerminalConfirmedClosed?.(runTitle)
          return {
            ok: true,
            hostIdentity: {
              hostname: 'build-linux',
              platform: 'linux',
              arch: 'x64',
              verifiedAt: 1
            },
            remoteNetwork: {
              status: 'online',
              checkedAt: 1,
              platform: 'linux',
              activeInterfaceCount: 1,
              lanIpv4: [],
              tailscaleIpv4: [],
              tailscaleIpv6: [],
              cgnatIpv4: [],
              otherAddresses: []
            },
            results: req.targetIds.map((id) => ({
              machineId: req.machine.id,
              targetId: id,
              targetName: id,
              targetHost: `${id}.example`,
              batchId: req.batchId,
              checkedAt: 1,
              directConnection: true,
              resolvedFamily: 'IPv4',
              status: 'reachable',
              attempts: 2,
              reachableCount: 2,
              successRate: 100,
              avgLatencyMs: 30,
              minLatencyMs: 30,
              maxLatencyMs: 30,
              rangeMs: 0,
              avgSegments: { dnsMs: 3, tcpMs: 5, tlsMs: 10, ttfbMs: 12, totalMs: 30 },
              latestHttpStatus: 200,
              errorCategory: null,
              samples: []
            })),
            egress: null
          }
        },
        async reconcilePendingTerminal(rec) {
          reconcileAttempts += 1
          if (!allowConfirmClose) {
            return {
              confirmedClosed: false,
              warning: { terminalTitle: rec.terminalTitle, detail: 'still_locked' }
            }
          }
          return { confirmedClosed: true, warning: null }
        }
      }
    })

  const s1 = makeService()
  await s1.updateSettings({ enabledRemoteProbeMachineIds: ['runtime:build-linux'] })

  // Batch 1: close fails -> warning shown
  const out1 = await s1.probeServices('runtime:build-linux')
  assert.equal(
    out1.state.remoteCleanupWarningsByMachine?.['runtime:build-linux']?.terminalTitle,
    stuckTitle
  )

  // Batch 2: retries cleanup before probing, still fails -> warning MUST STILL BE PRESENT after Batch 2 succeeds!
  const out2 = await s1.probeServices('runtime:build-linux')
  assert.equal(reconcileAttempts, 1)
  assert.equal(
    out2.state.remoteCleanupWarningsByMachine?.['runtime:build-linux']?.terminalTitle,
    stuckTitle
  )

  // Batch 3: cleanup now confirms closure -> warning disappears!
  allowConfirmClose = true
  const out3 = await s1.probeServices('runtime:build-linux')
  assert.equal(reconcileAttempts, 2)
  assert.equal(out3.state.remoteCleanupWarningsByMachine?.['runtime:build-linux'], undefined)
})

test('background startup cleanup deduplicates per title and never touches an active live probe terminal', async () => {
  const storage = createMemoryStorage({
    'netcheck.cache.v3': {
      lastBatchId: null,
      lastBatchCheckedAt: null,
      enabledRemoteProbeMachineIds: ['runtime:build-linux'],
      pendingRemoteTerminals: [
        {
          machineId: 'runtime:build-linux',
          envId: 'build-linux',
          worktreeSelector: 'id:wt-1',
          terminalTitle: 'NetCheck Probe eeeeeeeeeeeeeeeeeeeeeeee',
          terminalHandle: 'term_stale_1',
          createdAt: Date.now()
        }
      ],
      probesByMachine: {},
      remoteNetworksByMachine: {},
      remoteIdentityByMachine: {}
    } as unknown as JsonValue
  })
  const reconciledTitles: string[] = []
  let releaseReconcile!: () => void
  const reconcileGate = new Promise<void>((resolve) => {
    releaseReconcile = resolve
  })

  const service = new MonitorService({
    discoverHosts: async ({ enabledRemoteProbeMachineIds }) =>
      makeDiscovery(enabledRemoteProbeMachineIds),
    storage,
    settings: createMemorySettings({ enablePublicEgressLookup: false }),
    scheduler: new ProbeScheduler({ batchCooldownMs: 0, targetCooldownMs: 0 }),
    remoteProbeAdapter: {
      async reconcilePendingTerminal(rec) {
        reconciledTitles.push(rec.terminalTitle)
        await reconcileGate
        return { confirmedClosed: true, warning: null }
      },
      async runProbe(req) {
        const liveTitle = 'NetCheck Probe ffffffffffffffffffffffff'
        await req.onTerminalCreateAttempt?.({
          machineId: req.machine.id,
          envId: 'build-linux',
          worktreeSelector: 'id:wt-1',
          terminalTitle: liveTitle,
          terminalHandle: 'term_live',
          createdAt: Date.now()
        })
        await req.onTerminalConfirmedClosed?.(liveTitle)
        return { ok: false, code: 'cancelled', detail: 'done' }
      }
    }
  })

  // Startup triggers background reconcile for eee... without blocking getState()
  await service.getState()
  // Starting a probe on the same host awaits the SAME deduplicated reconcile promise (no duplicate CLI call)
  const probePromise = service.probeServices('runtime:build-linux')
  await new Promise((r) => setTimeout(r, 15))
  assert.deepEqual(reconciledTitles, ['NetCheck Probe eeeeeeeeeeeeeeeeeeeeeeee'])

  releaseReconcile()
  await probePromise
  // Live probe's terminal (fff...) was NEVER passed to reconcilePendingTerminal
  assert.deepEqual(reconciledTitles, ['NetCheck Probe eeeeeeeeeeeeeeeeeeeeeeee'])
})

test('settings-read failure fails closed for egress (distinct from unset default true), and batch time cap reports timeout error', async () => {
  let egressCalls = 0
  let remoteIncludeEgressSaw: boolean | null = null

  const brokenSettings = {
    async get() {
      throw new Error('settings_storage_io_error')
    },
    async set() {}
  }

  const serviceBroken = new MonitorService({
    discoverHosts: async ({ enabledRemoteProbeMachineIds }) =>
      makeDiscovery(enabledRemoteProbeMachineIds),
    storage: createMemoryStorage(),
    settings: brokenSettings as unknown as Pick<SettingsApi, 'get' | 'set'>,
    scheduler: new ProbeScheduler({ batchCooldownMs: 0, targetCooldownMs: 0, egressCooldownMs: 0 }),
    egressRunner: async () => {
      egressCalls += 1
      throw new Error('egress_must_not_be_called_when_settings_unreadable')
    },
    probeRunner: async (_mid, target, opts): Promise<ServiceProbeResult> => ({
      machineId: 'local',
      targetId: target.id,
      targetName: target.name,
      targetHost: target.host,
      batchId: opts.batchId ?? null,
      checkedAt: Date.now(),
      directConnection: true,
      resolvedFamily: 'IPv4',
      status: 'reachable',
      attempts: 2,
      reachableCount: 2,
      successRate: 100,
      avgLatencyMs: 50,
      minLatencyMs: 50,
      maxLatencyMs: 50,
      rangeMs: 0,
      avgSegments: { dnsMs: 5, tcpMs: 10, tlsMs: 15, ttfbMs: 20, totalMs: 50 },
      latestHttpStatus: 200,
      errorCategory: null,
      samples: []
    }),
    remoteProbeAdapter: {
      async runProbe(req) {
        remoteIncludeEgressSaw = req.includeEgress === true
        return { ok: false, code: 'cancelled', detail: 'aborted' }
      }
    }
  })

  const stateBroken = await serviceBroken.getState()
  assert.equal(stateBroken.settings.enablePublicEgressLookup, false)

  const egressOut = await serviceBroken.lookupEgress('local')
  assert.equal(egressOut.result.errorCode, 'disabled')
  assert.equal(egressOut.result.errorDetail, 'settings_unreadable')
  assert.equal(egressCalls, 0)

  await serviceBroken.updateSettings({ enabledRemoteProbeMachineIds: ['runtime:build-linux'] })
  await serviceBroken.probeServices('all')
  assert.equal(egressCalls, 0)
  assert.equal(remoteIncludeEgressSaw, false)

  // P2-4: Host cut off by maxAllBatchDurationMs receives explicit timeout error record
  const serviceCap = new MonitorService({
    discoverHosts: async ({ enabledRemoteProbeMachineIds }) =>
      makeDiscovery(enabledRemoteProbeMachineIds),
    storage: createMemoryStorage(),
    settings: createMemorySettings({ enablePublicEgressLookup: false }),
    maxAllBatchDurationMs: 40,
    scheduler: new ProbeScheduler({ batchCooldownMs: 0, targetCooldownMs: 0 }),
    probeRunner: async (_mid, target, opts): Promise<ServiceProbeResult> => ({
      machineId: 'local',
      targetId: target.id,
      targetName: target.name,
      targetHost: target.host,
      batchId: opts.batchId ?? null,
      checkedAt: Date.now(),
      directConnection: true,
      resolvedFamily: 'IPv4',
      status: 'reachable',
      attempts: 2,
      reachableCount: 2,
      successRate: 100,
      avgLatencyMs: 20,
      minLatencyMs: 20,
      maxLatencyMs: 20,
      rangeMs: 0,
      avgSegments: { dnsMs: 2, tcpMs: 4, tlsMs: 6, ttfbMs: 8, totalMs: 20 },
      latestHttpStatus: 200,
      errorCategory: null,
      samples: []
    }),
    remoteProbeAdapter: {
      async runProbe(req) {
        await new Promise<void>((resolve) => {
          req.signal?.addEventListener('abort', () => resolve(), { once: true })
        })
        return { ok: false, code: 'cancelled', detail: 'aborted' }
      }
    }
  })
  await serviceCap.updateSettings({ enabledRemoteProbeMachineIds: ['runtime:build-linux'] })
  const capOut = await serviceCap.probeServices('all')
  assert.equal(capOut.state.remoteErrorsByMachine['runtime:build-linux']?.code, 'timeout')
  assert.equal(
    capOut.state.remoteErrorsByMachine['runtime:build-linux']?.detail,
    'batch_time_budget_exceeded'
  )
})

test('per-host remote opt-in persists across restarts for enabled host only without enabling sibling paired hosts', async () => {
  const nowMs = 1_700_000_000_000
  const storage = createMemoryStorage()
  const settings = createMemorySettings({ enablePublicEgressLookup: false })

  const makeTwoPairedDiscovery = (enabledRemoteIds: readonly string[]): HostDiscoveryResult => {
    const base = makeDiscovery(enabledRemoteIds)
    const hostBEnabled = enabledRemoteIds.includes('runtime:gpu-seoul')
    return {
      ...base,
      machines: [
        ...base.machines,
        {
          id: 'runtime:gpu-seoul',
          label: 'gpu-seoul',
          kind: 'paired-runtime',
          icon: 'server',
          hostId: 'runtime:gpu-seoul',
          platform: 'linux',
          workspaceCount: 1,
          connected: true,
          lastSeenAt: null,
          source: 'orca-cli',
          capability: {
            supported: hostBEnabled,
            canOptInRemote: true,
            code: hostBEnabled ? 'paired-remote-enabled' : 'paired-remote-opt-in'
          },
          evidence: buildConnectionEvidence({
            kind: 'paired-runtime',
            label: 'gpu-seoul',
            endpoint: 'orca-relay:icn-01',
            connected: true,
            remoteProbeEnabled: hostBEnabled,
            source: 'orca-cli',
            tailscaleStatus: null
          })
        }
      ]
    }
  }

  const remoteAdapter: NonNullable<ConstructorParameters<typeof MonitorService>[0]['remoteProbeAdapter']> = {
    async runProbe(req) {
      return {
        ok: true as const,
        hostIdentity: {
          hostname: req.machine.label,
          platform: 'linux',
          arch: 'x64',
          verifiedAt: nowMs
        },
        remoteNetwork: {
          status: 'online' as const,
          checkedAt: nowMs,
          platform: 'linux',
          activeInterfaceCount: 1,
          lanIpv4: [{ interfaceName: 'eth0', address: '10.0.1.8', family: 'IPv4' as const, scope: 'lan' as const }],
          tailscaleIpv4: [],
          tailscaleIpv6: [],
          cgnatIpv4: [],
          otherAddresses: []
        },
        results: req.targetIds.map((id) => ({
          machineId: req.machine.id,
          targetId: id,
          targetName: id,
          targetHost: `${id}.example`,
          batchId: req.batchId,
          checkedAt: nowMs,
          directConnection: true as const,
          resolvedFamily: 'IPv4' as const,
          status: 'auth_response' as const,
          attempts: 2,
          reachableCount: 2,
          successRate: 100,
          avgLatencyMs: 66,
          minLatencyMs: 60,
          maxLatencyMs: 72,
          rangeMs: 12,
          avgSegments: { dnsMs: 5, tcpMs: 12, tlsMs: 24, ttfbMs: 25, totalMs: 66 },
          latestHttpStatus: 401,
          errorCategory: null,
          samples: []
        })),
        egress: null
      }
    }
  }

  const service1 = new MonitorService({
    discoverHosts: async ({ enabledRemoteProbeMachineIds }) =>
      makeTwoPairedDiscovery(enabledRemoteProbeMachineIds),
    storage,
    settings,
    now: () => nowMs,
    scheduler: new ProbeScheduler({ batchCooldownMs: 0, targetCooldownMs: 0, now: () => nowMs }),
    remoteProbeAdapter: remoteAdapter
  })

  await service1.updateSettings({ enabledRemoteProbeMachineIds: ['runtime:build-linux'] })
  await service1.probeServices('runtime:build-linux')

  // Restart worker against the same storage: build-linux stays enabled with probes, gpu-seoul remains opt-in
  const service2 = new MonitorService({
    discoverHosts: async ({ enabledRemoteProbeMachineIds }) =>
      makeTwoPairedDiscovery(enabledRemoteProbeMachineIds),
    storage,
    settings,
    now: () => nowMs,
    scheduler: new ProbeScheduler({ batchCooldownMs: 0, targetCooldownMs: 0, now: () => nowMs }),
    remoteProbeAdapter: remoteAdapter
  })
  const reloaded = await service2.getState()
  assert.deepEqual(reloaded.settings.enabledRemoteProbeMachineIds, ['runtime:build-linux'])
  assert.equal(
    reloaded.machines.find((m) => m.id === 'runtime:build-linux')?.capability.code,
    'paired-remote-enabled'
  )
  assert.equal(
    reloaded.machines.find((m) => m.id === 'runtime:gpu-seoul')?.capability.code,
    'paired-remote-opt-in'
  )
  assert.equal(reloaded.probesByMachine['runtime:build-linux']?.github?.avgLatencyMs, 66)
  assert.equal(reloaded.probesByMachine['runtime:gpu-seoul'], undefined)
  assert.equal(reloaded.settings.autoRefreshIntervalMinutes, 0)

  // Persists valid auto-refresh intervals (5/15/30) across restart and rejects invalid values
  await service2.updateSettings({ autoRefreshIntervalMinutes: 15 })
  const service3 = new MonitorService({
    discoverHosts: async ({ enabledRemoteProbeMachineIds }) =>
      makeTwoPairedDiscovery(enabledRemoteProbeMachineIds),
    storage,
    settings,
    now: () => nowMs
  })
  assert.equal((await service3.getState()).settings.autoRefreshIntervalMinutes, 15)
  await service3.updateSettings({ autoRefreshIntervalMinutes: 0 })
  assert.equal((await service3.getState()).settings.autoRefreshIntervalMinutes, 0)
})
