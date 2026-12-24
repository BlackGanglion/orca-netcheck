import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildMachineCatalog,
  discoverMachines,
  parseEnvironmentsJson,
  parseSshHostsJson,
  resolveOrcaCliCommand
} from '../src/worker/host-adapter.ts'

test('deduplicates paired environment + underlying SSH target ONLY on unambiguous 1-to-1 sshTargetId', () => {
  const realRedactedEnv = {
    id: 'local',
    ok: true,
    result: {
      environments: [
        {
          id: 'env-1',
          name: 'build-linux',
          hostPlatform: 'linux',
          lastUsedAt: 1_700_000_000_000,
          connectionDependency: 'ssh-tunnel',
          endpoints: [{ id: 'ep-1', kind: 'websocket', endpoint: 'ws://127.0.0.1:41001/' }],
          preferredEndpointId: 'ep-1',
          orcadDeployment: { sshTargetId: 'ssh-1001', localPort: 41001, remotePort: 6800 }
        },
        {
          id: 'env-2',
          name: 'paired-mac',
          hostPlatform: 'darwin',
          connectionDependency: 'ssh-tunnel',
          endpoints: [{ id: 'ep-2', kind: 'websocket', endpoint: 'ws://127.0.0.1:41002/' }],
          preferredEndpointId: 'ep-2',
          orcadDeployment: { sshTargetId: 'ssh-1002', localPort: 41002, remotePort: 6768 }
        }
      ]
    }
  }

  const realRedactedHosts = {
    id: 'local',
    ok: true,
    result: {
      hosts: [
        { kind: 'local', name: 'this machine', id: 'local', platform: 'darwin' },
        { kind: 'ssh', name: 'build-linux', id: 'ssh-1001', connected: true },
        { kind: 'ssh', name: 'paired-mac', id: 'ssh-1002', connected: true },
        { kind: 'ssh', name: 'standalone-gpu', id: 'ssh-9999', connected: false },
        { kind: 'environment', name: 'build-linux', id: 'env-1', platform: 'linux' }
      ]
    }
  }

  const envs = parseEnvironmentsJson(realRedactedEnv)
  const sshHosts = parseSshHostsJson(realRedactedHosts)
  assert.equal(envs[0]?.linkedSshTargetId, 'ssh-1001')
  assert.equal(envs[1]?.linkedSshTargetId, 'ssh-1002')
  assert.equal(sshHosts.length, 3)

  const catalog = buildMachineCatalog({
    localLabel: 'local-mac',
    localPlatform: 'darwin',
    hostApiWorkspaces: [
      { hostId: 'local' },
      { hostId: 'runtime:env-1' },
      { hostId: 'ssh:ssh-1001' }
    ],
    environments: envs,
    sshHosts,
    tailscaleStatus: null
  })

  // 1 local + 2 deduplicated paired runtimes + 1 unlinked standalone SSH = 4 rows total
  assert.equal(catalog.length, 4)
  const buildLinux = catalog.find((m) => m.id === 'runtime:env-1')
  assert.ok(buildLinux)
  assert.equal(buildLinux.linkedSshTarget?.id, 'ssh-1001')
  assert.equal(buildLinux.linkedSshTarget?.connected, true)
  assert.equal(buildLinux.workspaceCount, 2)
  assert.equal(buildLinux.connected, null)
  assert.equal(buildLinux.capability.canOptInRemote, true)
  assert.equal(
    catalog.some((m) => m.id === 'ssh:ssh-1001'),
    false
  )
  assert.equal(
    catalog.some((m) => m.id === 'ssh:ssh-1002'),
    false
  )
  assert.equal(
    catalog.some((m) => m.id === 'ssh:ssh-9999'),
    true
  )
})

test('NEVER merges same-name hosts without sshTargetId or ambiguous duplicate sshTargetId', () => {
  // Case A: Same name "prod-box" + loopback endpoint, but NO linkedSshTargetId -> MUST stay 2 rows
  const sameNameCatalog = buildMachineCatalog({
    localLabel: 'local-mac',
    localPlatform: 'darwin',
    hostApiWorkspaces: [],
    environments: [
      {
        id: 'env-a',
        name: 'prod-box',
        endpoint: 'ws://127.0.0.1:50001/',
        connectionDependency: 'ssh-tunnel',
        linkedSshTargetId: null,
        platform: 'linux',
        connected: true,
        lastSeenAt: null
      }
    ],
    sshHosts: [{ id: 'ssh-other', label: 'prod-box', connected: true, lastSeenAt: null }],
    tailscaleStatus: null
  })
  assert.equal(sameNameCatalog.length, 3)
  assert.equal(
    sameNameCatalog.some((m) => m.id === 'runtime:env-a'),
    true
  )
  assert.equal(
    sameNameCatalog.some((m) => m.id === 'ssh:ssh-other'),
    true
  )

  // Case B: Ambiguous — two environments claim the same sshTargetId -> MUST NOT merge
  const ambiguousCatalog = buildMachineCatalog({
    localLabel: 'local-mac',
    localPlatform: 'darwin',
    hostApiWorkspaces: [],
    environments: [
      {
        id: 'env-x',
        name: 'host-x',
        endpoint: 'ws://127.0.0.1:50002/',
        connectionDependency: 'ssh-tunnel',
        linkedSshTargetId: 'ssh-shared',
        platform: 'linux',
        connected: true,
        lastSeenAt: null
      },
      {
        id: 'env-y',
        name: 'host-y',
        endpoint: 'ws://127.0.0.1:50003/',
        connectionDependency: 'ssh-tunnel',
        linkedSshTargetId: 'ssh-shared',
        platform: 'linux',
        connected: true,
        lastSeenAt: null
      }
    ],
    sshHosts: [{ id: 'ssh-shared', label: 'shared-ssh', connected: true, lastSeenAt: null }],
    tailscaleStatus: null
  })
  assert.equal(ambiguousCatalog.length, 4)
  assert.equal(
    ambiguousCatalog.some((m) => m.id === 'ssh:ssh-shared'),
    true
  )
})

test('selects platform-correct Orca CLI binary (orca-ide on Linux, never GNOME orca)', () => {
  assert.equal(
    resolveOrcaCliCommand('linux', {}, () => false, '/home/user'),
    'orca-ide'
  )
  assert.equal(
    resolveOrcaCliCommand(
      'linux',
      {},
      (p) => p === '/home/user/.orca/cli/bin/orca-ide',
      '/home/user'
    ),
    '/home/user/.orca/cli/bin/orca-ide'
  )
  assert.equal(
    resolveOrcaCliCommand('darwin', {}, () => false, '/Users/demo'),
    'orca'
  )
  assert.equal(
    resolveOrcaCliCommand(
      'darwin',
      {},
      (p) => p === '/Users/demo/.orca/cli/bin/orca',
      '/Users/demo'
    ),
    '/Users/demo/.orca/cli/bin/orca'
  )
  assert.equal(
    resolveOrcaCliCommand('win32', {}, () => false, 'C:\\Users\\demo'),
    'orca.exe'
  )
})

test('discoverMachines reports CLI failure diagnostics and refreshes cleanly', async () => {
  const result = await discoverMachines(
    {
      host: {
        has: () => false,
        call: async () => {
          throw new Error('unused')
        }
      }
    },
    {
      enableTailscaleStatus: false,
      cliReader: {
        orcaCliCommand: 'orca-ide',
        readEnvironments: async () => ({ status: 'failed', data: [] }),
        readSshHosts: async () => ({ status: 'ok', data: [] }),
        readTailscaleStatus: async () => ({
          status: 'disabled',
          data: { available: false, disabled: true, selfIps: [], peers: [] }
        })
      }
    }
  )

  assert.equal(result.machines.length, 1)
  assert.equal(result.diagnostics.orcaCliCommand, 'orca-ide')
  assert.equal(result.diagnostics.environmentsStatus, 'failed')
  assert.equal(result.diagnostics.sshHostsStatus, 'ok')
  assert.equal(result.diagnostics.tailscaleStatus, 'disabled')
})

test('P2-7 & P2-2 regressions: idle SSH link does not block paired host, and Windows paired host is marked unsupported', () => {
  const catalog = buildMachineCatalog({
    localLabel: 'local-mac',
    localPlatform: 'darwin',
    hostApiWorkspaces: [],
    environments: [
      {
        id: 'env-idle-ssh',
        name: 'mac-mini',
        endpoint: 'ws://127.0.0.1:41002/',
        connectionDependency: 'ssh-tunnel',
        linkedSshTargetId: 'ssh-2001',
        platform: 'darwin',
        connected: null,
        lastSeenAt: null
      },
      {
        id: 'env-win',
        name: 'win-box',
        endpoint: 'ws://100.64.0.9:6800/',
        connectionDependency: null,
        linkedSshTargetId: null,
        platform: 'win32',
        connected: true,
        lastSeenAt: null
      }
    ],
    sshHosts: [{ id: 'ssh-2001', label: 'mac-mini', connected: false, lastSeenAt: null }],
    tailscaleStatus: null,
    enabledRemoteProbeMachineIds: ['runtime:env-win']
  })

  const pairedMac = catalog.find((m) => m.id === 'runtime:env-idle-ssh')
  assert.ok(pairedMac)
  assert.equal(pairedMac.connected, null)
  assert.equal(pairedMac.linkedSshTarget?.connected, false)
  assert.equal(pairedMac.capability.canOptInRemote, true)
  assert.equal(pairedMac.capability.code, 'paired-remote-opt-in')

  const winBox = catalog.find((m) => m.id === 'runtime:env-win')
  assert.ok(winBox)
  assert.equal(winBox.capability.supported, false)
  assert.equal(winBox.capability.canOptInRemote, false)
  assert.equal(winBox.capability.code, 'remote-windows-unsupported')
  assert.equal(winBox.evidence.probeSource.kind, 'unavailable-windows-unsupported')
})
