import assert from 'node:assert/strict'
import test from 'node:test'
import { formatObservedPathDetail, formatShortConnectionLabel } from '../src/i18n/format.ts'
import type { LocalNetworkSnapshot, MachineInfo } from '../src/shared/types.ts'
import {
  buildConnectionEvidence,
  type TailscaleStatusSnapshot
} from '../src/worker/connection-path.ts'
import {
  correlateSshTunnels,
  parseLinuxRouteGet,
  parseLsofTcpOutput,
  parseMacOsRouteGet,
  parseSshGOutput
} from '../src/worker/ssh-tunnel-evidence.ts'

const SAMPLE_TS: TailscaleStatusSnapshot = {
  available: true,
  selfIps: ['100.80.0.12'],
  peers: [
    {
      hostName: 'server',
      dnsName: 'server.tailnet.ts.net.',
      tailscaleIps: ['100.80.0.16'],
      online: true,
      active: true,
      curAddr: '192.168.1.35:41641',
      relay: 'sjc'
    },
    {
      hostName: 'dev-tokyo',
      dnsName: 'dev-tokyo.tailnet.ts.net.',
      tailscaleIps: ['100.91.42.7'],
      online: true,
      active: true,
      curAddr: null,
      relay: 'nrt'
    }
  ]
}

const SAMPLE_LOCAL_NET: LocalNetworkSnapshot = {
  status: 'online',
  checkedAt: 1_700_000_000_000,
  platform: 'darwin',
  activeInterfaceCount: 2,
  lanIpv4: [{ interfaceName: 'en0', address: '192.168.10.10', family: 'IPv4', scope: 'lan' }],
  tailscaleIpv4: [
    { interfaceName: 'utun12', address: '100.80.0.12', family: 'IPv4', scope: 'tailscale' }
  ],
  tailscaleIpv6: [],
  cgnatIpv4: [],
  otherAddresses: []
}

function makeSshMachine(
  id: string,
  label: string,
  endpoint: string | null,
  sshTunnel: ReturnType<typeof correlateSshTunnels>[string] | null
): MachineInfo {
  return {
    id,
    label,
    kind: 'paired-runtime',
    icon: 'server',
    hostId: id,
    platform: 'linux',
    workspaceCount: 1,
    connected: true,
    lastSeenAt: null,
    source: 'orca-cli',
    capability: { supported: true, canOptInRemote: true, code: 'paired-remote-enabled' },
    evidence: buildConnectionEvidence({
      kind: 'paired-runtime',
      label,
      endpoint,
      connectionDependency: 'ssh-tunnel',
      connected: true,
      remoteProbeEnabled: true,
      source: 'orca-cli',
      tailscaleStatus: SAMPLE_TS,
      sshTunnel
    })
  }
}

test('matches Tailscale peers strictly by exact IP or full ts.net DNS name, never display label', () => {
  // Label collision ("server") with unrelated 100.64/10 CGNAT IP MUST NOT match Tailscale peer
  const labelCollision = buildConnectionEvidence({
    kind: 'paired-runtime',
    label: 'server',
    endpoint: 'wss://100.70.1.9:8443',
    connected: true,
    source: 'orca-cli',
    tailscaleStatus: SAMPLE_TS
  })
  assert.equal(labelCollision.orcaConfigured.kind, 'cgnat-vpn')
  assert.equal(labelCollision.tailscalePeer.kind, 'not-matched')

  // Full *.ts.net endpoint matches exact DNSName cleanly
  const fqdnMatch = buildConnectionEvidence({
    kind: 'paired-runtime',
    label: 'tokyo-box',
    endpoint: 'wss://dev-tokyo.tailnet.ts.net:6800',
    connected: true,
    source: 'orca-cli',
    tailscaleStatus: SAMPLE_TS
  })
  assert.equal(fqdnMatch.orcaConfigured.kind, 'tailscale-direct')
  assert.equal(fqdnMatch.tailscalePeer.kind, 'derp-relay')
  assert.equal(fqdnMatch.tailscalePeer.derpRegion, 'nrt')

  // Exact IP takes precedence even if label matches another peer
  const exactIpWins = buildConnectionEvidence({
    kind: 'paired-runtime',
    label: 'server',
    endpoint: 'ws://100.91.42.7:6800',
    connected: true,
    source: 'orca-cli',
    tailscaleStatus: SAMPLE_TS
  })
  assert.equal(exactIpWins.orcaConfigured.kind, 'tailscale-direct')
  assert.equal(exactIpWins.tailscalePeer.peerIp, '100.91.42.7')
  assert.equal(exactIpWins.tailscalePeer.kind, 'derp-relay')
})

test('never misclassifies loopback ssh-tunnel endpoint as local direct and keeps SSH auth unknown', () => {
  const evidence = buildConnectionEvidence({
    kind: 'paired-runtime',
    label: 'build-linux',
    endpoint: 'ws://127.0.0.1:41923',
    connectionDependency: 'ssh-tunnel',
    connected: true,
    source: 'orca-cli',
    tailscaleStatus: SAMPLE_TS
  })

  assert.equal(evidence.orcaConfigured.kind, 'ssh-tunnel')
  assert.equal(evidence.activeSession.kind, 'unknown')
  assert.equal(evidence.activeSession.verified, false)
  assert.equal(evidence.sshAuth.kind, 'unknown')
  assert.equal(evidence.probeSource.kind, 'paired-remote-opt-in-disabled')

  const optedIn = buildConnectionEvidence({
    kind: 'paired-runtime',
    label: 'build-linux',
    endpoint: 'ws://127.0.0.1:41923',
    connectionDependency: 'ssh-tunnel',
    connected: true,
    remoteProbeEnabled: true,
    source: 'orca-cli',
    tailscaleStatus: SAMPLE_TS
  })
  assert.equal(optedIn.probeSource.kind, 'paired-orca-remote-terminal')
})

test('marks disconnected SSH host as not-connected (not offline) and keeps SSH auth unknown', () => {
  const disconnected = buildConnectionEvidence({
    kind: 'ssh',
    label: 'archive',
    endpoint: null,
    connected: false,
    source: 'orca-cli',
    tailscaleStatus: SAMPLE_TS
  })
  assert.equal(disconnected.activeSession.kind, 'not-connected')
  assert.equal(disconnected.sshAuth.kind, 'unknown')
  assert.equal(disconnected.probeSource.kind, 'unavailable-remote-not-connected')
})

test('SSH tunnel evidence: verifies SSH · Tailscale and SSH · LAN strictly and rejects false positives', () => {
  const lsofSample = [
    'COMMAND   PID  USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME',
    'Orca    12345 demo    77u  IPv4 0xaaaaaaaaaaaaaaaa      0t0  TCP 127.0.0.1:41001 (LISTEN)',
    'Orca    12345 demo    78u  IPv4 0xbbbbbbbbbbbbbbbb      0t0  TCP 127.0.0.1:41002 (LISTEN)',
    'Orca    12345 demo    82u  IPv4 0xcccccccccccccccc      0t0  TCP 100.80.0.12:51814->100.91.42.7:22 (ESTABLISHED)',
    'Orca    12345 demo    84u  IPv4 0xdddddddddddddddd      0t0  TCP 192.168.10.10:51999->192.168.10.42:22 (ESTABLISHED)',
    'ssh     31000 demo     4u  IPv4 0x1111111111111111      0t0  TCP 127.0.0.1:41003 (LISTEN)',
    'ssh     31000 demo     3u  IPv4 0x2222222222222222      0t0  TCP 192.168.10.10:52001->192.168.99.5:22 (ESTABLISHED)',
    'ssh     32000 demo     4u  IPv4 0x3333333333333333      0t0  TCP 127.0.0.1:41004 (LISTEN)',
    'ssh     32000 demo     3u  IPv4 0x4444444444444444      0t0  TCP 100.80.0.12:52002->100.70.1.9:22 (ESTABLISHED)'
  ].join('\n')

  const parsedLsof = parseLsofTcpOutput(lsofSample)
  assert.equal(parsedLsof.listeners.length, 4)
  assert.equal(parsedLsof.established.length, 4)

  const macDirectRoute = parseMacOsRouteGet(
    '   route to: 192.168.10.42\ndestination: 192.168.10.42\n  interface: en0\n      flags: <UP,HOST,DONE,LLINFO,WASCLONED>\n'
  )
  assert.equal(macDirectRoute.isDirectLink, true)
  assert.equal(macDirectRoute.hasGateway, false)
  assert.equal(macDirectRoute.interfaceName, 'en0')

  const macUtunGatewayRoute = parseMacOsRouteGet(
    '   route to: 192.168.99.5\ndestination: 128.0.0.0\n    gateway: 198.18.0.1\n  interface: utun5\n      flags: <UP,GATEWAY,DONE,STATIC,PRCLONING>\n'
  )
  assert.equal(macUtunGatewayRoute.hasGateway, true)
  assert.equal(macUtunGatewayRoute.isDirectLink, false)

  const linuxDirectRoute = parseLinuxRouteGet('192.168.10.42 dev eth0 src 192.168.10.10 uid 1000')
  assert.equal(linuxDirectRoute.isDirectLink, true)
  assert.equal(linuxDirectRoute.hasGateway, false)
  const linuxViaGw = parseLinuxRouteGet('192.168.99.5 via 192.168.10.1 dev eth0 src 192.168.10.10')
  assert.equal(linuxViaGw.isDirectLink, false)
  assert.equal(linuxViaGw.hasGateway, true)

  const parsedSshG = parseSshGOutput('hostname 100.91.42.7\nport 22\nproxyjump none\n')
  assert.equal(parsedSshG.hostname, '100.91.42.7')
  assert.equal(parsedSshG.hasProxy, false)
  const parsedSshGProxy = parseSshGOutput('hostname 192.168.10.42\nport 22\nproxyjump bastion\n')
  assert.equal(parsedSshGProxy.hasProxy, true)

  const observed = correlateSshTunnels({
    candidates: [
      {
        machineId: 'runtime:ts-host',
        localPort: 41001,
        sshAlias: 'ts-host',
        connected: true,
        remoteKnownIps: ['100.91.42.7', '192.168.10.88']
      },
      {
        machineId: 'runtime:lan-host',
        localPort: 41002,
        sshAlias: 'lan-host',
        connected: true,
        remoteKnownIps: ['192.168.10.42']
      },
      {
        // Private IP routed over utun5 with gateway -> MUST NOT be classified as LAN!
        machineId: 'runtime:vpn-priv',
        localPort: 41003,
        sshAlias: 'vpn-priv',
        connected: true
      },
      {
        // 100.64/10 CGNAT IP NOT in tailscale status -> MUST NOT be classified as Tailscale!
        machineId: 'runtime:cgnat-only',
        localPort: 41004,
        sshAlias: 'server', // even collides with Tailscale peer name "server"!
        connected: true
      },
      {
        // Config-only (no active listening socket) -> MUST stay plain SSH!
        machineId: 'runtime:config-only',
        localPort: 41099,
        sshAlias: 'ts-host',
        connected: true
      }
    ],
    listeners: parsedLsof.listeners,
    established: parsedLsof.established,
    sshConfigByAlias: {
      'ts-host': parsedSshG,
      'lan-host': { hostname: '192.168.10.42', port: 22, hasProxy: false }
    },
    localNetwork: SAMPLE_LOCAL_NET,
    tailscaleStatus: SAMPLE_TS,
    routesByIp: {
      '192.168.10.42': macDirectRoute,
      '192.168.99.5': macUtunGatewayRoute
    }
  })

  // 1. Verified Tailscale DERP -> SSH · Tailscale (keeps sshAuth unknown & distinguishes DERP)
  const tsMachine = makeSshMachine(
    'runtime:ts-host',
    'dev-tokyo',
    'ws://127.0.0.1:41001',
    observed['runtime:ts-host']!
  )
  assert.equal(observed['runtime:ts-host']?.verified, true)
  assert.equal(observed['runtime:ts-host']?.transport, 'tailscale-derp')
  assert.equal(formatShortConnectionLabel(tsMachine, 'zh-CN'), 'SSH · Tailscale')
  assert.equal(formatShortConnectionLabel(tsMachine, 'en'), 'SSH · Tailscale')
  assert.equal(tsMachine.evidence.sshAuth.kind, 'unknown')
  assert.match(formatObservedPathDetail(tsMachine.evidence, 'zh-CN'), /DERP.*nrt/)

  // 2. Verified direct on-link LAN -> SSH · 局域网 / SSH · LAN
  const lanMachine = makeSshMachine(
    'runtime:lan-host',
    'mac-mini',
    'ws://127.0.0.1:41002',
    observed['runtime:lan-host']!
  )
  assert.equal(observed['runtime:lan-host']?.verified, true)
  assert.equal(observed['runtime:lan-host']?.transport, 'lan-direct')
  assert.equal(formatShortConnectionLabel(lanMachine, 'zh-CN'), 'SSH · 局域网')
  assert.equal(formatShortConnectionLabel(lanMachine, 'en'), 'SSH · LAN')
  assert.match(formatObservedPathDetail(lanMachine.evidence, 'zh-CN'), /en0/)

  // 3. Private IP via utun5 + gateway -> stays plain SSH!
  const vpnPriv = makeSshMachine(
    'runtime:vpn-priv',
    'vpn-priv',
    'ws://127.0.0.1:41003',
    observed['runtime:vpn-priv']!
  )
  assert.equal(observed['runtime:vpn-priv']?.verified, false)
  assert.equal(formatShortConnectionLabel(vpnPriv, 'zh-CN'), 'SSH')

  // 4. Unmatched 100.64/10 CGNAT (even with peer hostname collision) -> stays plain SSH!
  const cgnatOnly = makeSshMachine(
    'runtime:cgnat-only',
    'server',
    'ws://127.0.0.1:41004',
    observed['runtime:cgnat-only']!
  )
  assert.equal(observed['runtime:cgnat-only']?.verified, false)
  assert.equal(observed['runtime:cgnat-only']?.reason, 'unmatched_cgnat')
  assert.equal(formatShortConnectionLabel(cgnatOnly, 'zh-CN'), 'SSH')

  // 5. Config-only (no live listener) -> stays plain SSH!
  const cfgOnly = makeSshMachine(
    'runtime:config-only',
    'cfg-only',
    'ws://127.0.0.1:41099',
    observed['runtime:config-only']!
  )
  assert.equal(observed['runtime:config-only']?.verified, false)
  assert.equal(formatShortConnectionLabel(cfgOnly, 'zh-CN'), 'SSH')
})
