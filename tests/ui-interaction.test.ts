import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import { dirname, extname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { FIXED_SERVICE_TARGETS } from '../src/shared/services.ts'
import type { MonitorStatePayload } from '../src/shared/types.ts'
import { buildConnectionEvidence } from '../src/worker/connection-path.ts'
import { EGRESS_PROVIDERS } from '../src/worker/egress.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const DIST_DIR = join(ROOT, 'dist')
const SHOTS_DIR = join(ROOT, 'docs', 'screenshots')

const CHROMIUM_EXECUTABLE = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined

function loadPlaywright() {
  const require = createRequire(import.meta.url)
  const candidates = [
    join(ROOT, 'node_modules', 'playwright-core'),
    process.env.ORCA_NODE_MODULES ? join(process.env.ORCA_NODE_MODULES, 'playwright-core') : null
  ].filter((p): p is string => Boolean(p))
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return require(candidate)
    }
  }
  return require('playwright-core')
}

function createFixtureState(nowMs: number, options?: { stale?: boolean }): MonitorStatePayload {
  const staleOffset = options?.stale ? 15 * 60 * 1000 : 0
  const sampleTs = nowMs - staleOffset
  const batchId = 'batch-initial'

  const tsSnapshot = {
    available: true,
    selfIps: ['100.80.0.12'],
    peers: [
      {
        hostName: 'dev-tokyo',
        dnsName: 'dev-tokyo.example.ts.net.',
        tailscaleIps: ['100.91.42.7'],
        online: true,
        active: true,
        curAddr: null,
        relay: 'nrt'
      }
    ]
  }

  return {
    generatedAt: nowMs,
    lastBatchId: batchId,
    lastBatchCheckedAt: sampleTs,
    staleThresholdMs: 10 * 60 * 1000,
    egressExpiryMs: 30 * 60 * 1000,
    discovery: {
      orcaCliCommand: 'orca',
      environmentsStatus: 'ok',
      sshHostsStatus: 'ok',
      tailscaleStatus: 'ok'
    },
    machines: [
      {
        id: 'local',
        label: 'This Mac (Demo)',
        kind: 'local',
        icon: 'mac',
        hostId: 'local',
        platform: 'darwin',
        workspaceCount: 3,
        connected: true,
        lastSeenAt: null,
        source: 'local',
        capability: { supported: true, code: 'local-supported' },
        evidence: buildConnectionEvidence({
          kind: 'local',
          label: 'This Mac (Demo)',
          endpoint: null,
          connected: true,
          source: 'local',
          tailscaleStatus: tsSnapshot
        })
      },
      {
        id: 'runtime:dev-tokyo',
        label: 'dev-tokyo',
        kind: 'paired-runtime',
        icon: 'server',
        hostId: 'runtime:dev-tokyo',
        platform: 'linux',
        workspaceCount: 2,
        connected: true,
        lastSeenAt: nowMs - 12_000,
        source: 'combined',
        linkedSshTarget: {
          id: 'ssh-1001',
          hostId: 'ssh:ssh-1001',
          label: 'dev-tokyo',
          connected: true,
          lastSeenAt: null
        },
        capability: { supported: false, canOptInRemote: true, code: 'paired-remote-opt-in' },
        evidence: buildConnectionEvidence({
          kind: 'paired-runtime',
          label: 'dev-tokyo',
          endpoint: 'orca-relay:relay-nrt-02',
          connected: true,
          remoteProbeEnabled: false,
          source: 'orca-cli',
          tailscaleStatus: tsSnapshot
        })
      },
      {
        id: 'runtime:gpu-seoul',
        label: 'gpu-seoul',
        kind: 'paired-runtime',
        icon: 'server',
        hostId: 'runtime:gpu-seoul',
        platform: 'linux',
        workspaceCount: 1,
        connected: true,
        lastSeenAt: nowMs - 20_000,
        source: 'orca-cli',
        capability: { supported: false, canOptInRemote: true, code: 'paired-remote-opt-in' },
        evidence: buildConnectionEvidence({
          kind: 'paired-runtime',
          label: 'gpu-seoul',
          endpoint: 'ws://127.0.0.1:41001',
          connectionDependency: 'ssh-tunnel',
          connected: true,
          remoteProbeEnabled: false,
          source: 'orca-cli',
          tailscaleStatus: tsSnapshot,
          sshTunnel: {
            transport: 'tailscale-derp',
            verified: true,
            localIp: '100.80.0.12',
            peerIp: '100.91.42.7',
            peerPort: 22,
            routeInterface: null,
            tailscalePeerIp: '100.91.42.7',
            derpRegion: 'nrt',
            reason: null
          }
        })
      },
      {
        id: 'runtime:lab-ready',
        label: 'lab-ready',
        kind: 'paired-runtime',
        icon: 'desk',
        hostId: 'runtime:lab-ready',
        platform: 'darwin',
        workspaceCount: 1,
        connected: true,
        lastSeenAt: nowMs - 30_000,
        source: 'orca-cli',
        capability: { supported: true, canOptInRemote: true, code: 'paired-remote-enabled' },
        evidence: buildConnectionEvidence({
          kind: 'paired-runtime',
          label: 'lab-ready',
          endpoint: 'ws://127.0.0.1:41002',
          connectionDependency: 'ssh-tunnel',
          connected: true,
          remoteProbeEnabled: true,
          source: 'orca-cli',
          tailscaleStatus: tsSnapshot,
          sshTunnel: {
            transport: 'lan-direct',
            verified: true,
            localIp: '192.168.1.28',
            peerIp: '192.168.1.40',
            peerPort: 22,
            routeInterface: 'en0',
            tailscalePeerIp: null,
            derpRegion: null,
            reason: null
          }
        })
      },
      {
        id: 'runtime:win-build',
        label: 'win-build',
        kind: 'paired-runtime',
        icon: 'box',
        hostId: 'runtime:win-build',
        platform: 'win32',
        workspaceCount: 1,
        connected: true,
        lastSeenAt: nowMs - 45_000,
        source: 'orca-cli',
        capability: {
          supported: false,
          canOptInRemote: false,
          code: 'remote-windows-unsupported'
        },
        evidence: buildConnectionEvidence({
          kind: 'paired-runtime',
          label: 'win-build',
          endpoint: 'ws://100.91.42.19:6800',
          connected: true,
          windowsUnsupported: true,
          source: 'orca-cli',
          tailscaleStatus: tsSnapshot
        })
      },
      {
        id: 'ssh:archive',
        label: 'archive',
        kind: 'ssh',
        icon: 'box',
        hostId: 'ssh:archive',
        platform: null,
        workspaceCount: 0,
        connected: false,
        lastSeenAt: nowMs - 3_600_000,
        source: 'orca-cli',
        capability: { supported: false, code: 'remote-not-connected' },
        evidence: buildConnectionEvidence({
          kind: 'ssh',
          label: 'archive',
          endpoint: null,
          connected: false,
          source: 'orca-cli',
          tailscaleStatus: tsSnapshot
        })
      }
    ],
    localNetwork: {
      status: 'online',
      checkedAt: nowMs,
      platform: 'darwin',
      activeInterfaceCount: 2,
      lanIpv4: [{ interfaceName: 'en0', address: '192.168.1.28', family: 'IPv4', scope: 'lan' }],
      tailscaleIpv4: [
        { interfaceName: 'utun4', address: '100.80.0.12', family: 'IPv4', scope: 'tailscale' }
      ],
      tailscaleIpv6: [],
      cgnatIpv4: [],
      otherAddresses: []
    },
    remoteNetworksByMachine: {},
    remoteIdentityByMachine: {},
    remoteErrorsByMachine: {},
    settings: {
      language: 'zh-CN',
      appearance: 'light',
      enablePublicEgressLookup: true,
      enableTailscaleStatus: true,
      enabledRemoteProbeMachineIds: ['runtime:lab-ready'],
      autoRefreshIntervalMinutes: 0,
      probeSampleCount: 3,
      probeTimeoutMs: 4000
    },
    providers: [...EGRESS_PROVIDERS],
    targets: [...FIXED_SERVICE_TARGETS],
    egressByMachine: {},
    probesByMachine: {
      local: {
        github: {
          machineId: 'local',
          targetId: 'github',
          targetName: 'GitHub',
          targetHost: 'api.github.com',
          batchId,
          checkedAt: sampleTs,
          directConnection: true,
          resolvedFamily: 'IPv4',
          status: 'access_refused',
          attempts: 3,
          reachableCount: 3,
          successRate: 100,
          avgLatencyMs: 84,
          minLatencyMs: 79,
          maxLatencyMs: 91,
          rangeMs: 12,
          avgSegments: { dnsMs: 7, tcpMs: 18, tlsMs: 28, ttfbMs: 31, totalMs: 84 },
          latestHttpStatus: 200,
          errorCategory: null,
          samples: [
            {
              attempt: 1,
              outcome: 'ok',
              networkReachable: true,
              httpStatus: 200,
              resolvedFamily: 'IPv4',
              segments: { dnsMs: 7, tcpMs: 18, tlsMs: 28, ttfbMs: 29, totalMs: 82 },
              latencyMs: 82,
              errorCategory: null,
              errorCode: null
            },
            {
              attempt: 2,
              outcome: 'access_refused',
              networkReachable: true,
              httpStatus: 403,
              resolvedFamily: 'IPv4',
              segments: { dnsMs: 7, tcpMs: 18, tlsMs: 28, ttfbMs: 38, totalMs: 91 },
              latencyMs: 91,
              errorCategory: null,
              errorCode: null
            },
            {
              attempt: 3,
              outcome: 'ok',
              networkReachable: true,
              httpStatus: 200,
              resolvedFamily: 'IPv4',
              segments: { dnsMs: 7, tcpMs: 18, tlsMs: 28, ttfbMs: 26, totalMs: 79 },
              latencyMs: 79,
              errorCategory: null,
              errorCode: null
            }
          ]
        },
        openai: {
          machineId: 'local',
          targetId: 'openai',
          targetName: 'OpenAI',
          targetHost: 'api.openai.com',
          batchId,
          checkedAt: sampleTs,
          directConnection: true,
          resolvedFamily: 'IPv4',
          status: 'auth_response',
          attempts: 3,
          reachableCount: 3,
          successRate: 100,
          avgLatencyMs: 118,
          minLatencyMs: 110,
          maxLatencyMs: 127,
          rangeMs: 17,
          avgSegments: { dnsMs: 10, tcpMs: 24, tlsMs: 41, ttfbMs: 43, totalMs: 118 },
          latestHttpStatus: 401,
          errorCategory: null,
          samples: [
            {
              attempt: 1,
              outcome: 'auth_response',
              networkReachable: true,
              httpStatus: 401,
              resolvedFamily: 'IPv4',
              segments: { dnsMs: 10, tcpMs: 24, tlsMs: 41, ttfbMs: 43, totalMs: 118 },
              latencyMs: 118,
              errorCategory: null,
              errorCode: null
            }
          ]
        },
        anthropic: {
          machineId: 'local',
          targetId: 'anthropic',
          targetName: 'Anthropic',
          targetHost: 'api.anthropic.com',
          batchId,
          checkedAt: sampleTs,
          directConnection: true,
          resolvedFamily: null,
          status: 'unreachable',
          attempts: 3,
          reachableCount: 0,
          successRate: 0,
          avgLatencyMs: null,
          minLatencyMs: null,
          maxLatencyMs: null,
          rangeMs: null,
          avgSegments: null,
          latestHttpStatus: null,
          errorCategory: 'timeout',
          samples: []
        },
        gemini: {
          machineId: 'local',
          targetId: 'gemini',
          targetName: 'Gemini',
          targetHost: 'generativelanguage.googleapis.com',
          batchId,
          checkedAt: sampleTs,
          directConnection: true,
          resolvedFamily: 'IPv4',
          status: 'http_error',
          attempts: 3,
          reachableCount: 3,
          successRate: 100,
          avgLatencyMs: 65,
          minLatencyMs: 60,
          maxLatencyMs: 71,
          rangeMs: 11,
          avgSegments: { dnsMs: 5, tcpMs: 14, tlsMs: 22, ttfbMs: 24, totalMs: 65 },
          latestHttpStatus: 503,
          errorCategory: null,
          samples: [
            {
              attempt: 1,
              outcome: 'access_refused',
              networkReachable: true,
              httpStatus: 403,
              resolvedFamily: 'IPv4',
              segments: { dnsMs: 5, tcpMs: 14, tlsMs: 22, ttfbMs: 20, totalMs: 61 },
              latencyMs: 61,
              errorCategory: null,
              errorCode: null
            },
            {
              attempt: 2,
              outcome: 'rate_limited_http',
              networkReachable: true,
              httpStatus: 429,
              resolvedFamily: 'IPv4',
              segments: { dnsMs: 5, tcpMs: 14, tlsMs: 22, ttfbMs: 24, totalMs: 65 },
              latencyMs: 65,
              errorCategory: null,
              errorCode: null
            },
            {
              attempt: 3,
              outcome: 'http_error',
              networkReachable: true,
              httpStatus: 503,
              resolvedFamily: 'IPv4',
              segments: { dnsMs: 5, tcpMs: 14, tlsMs: 22, ttfbMs: 28, totalMs: 69 },
              latencyMs: 69,
              errorCategory: null,
              errorCode: null
            }
          ]
        }
      }
    },
    cooldowns: {
      egressRetryAfterMs: 0,
      batchProbeRetryAfterMs: 0,
      byTargetRetryAfterMs: { github: 0, openai: 0, anthropic: 0, gemini: 0 }
    }
  }
}

function startStaticServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const mimeTypes: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8'
  }
  const server = http.createServer((req, res) => {
    const reqPath = (req.url || '/panel.html').split('?')[0] ?? '/panel.html'
    const rel = reqPath === '/' ? 'panel.html' : reqPath.replace(/^\/+/, '')
    const full = join(DIST_DIR, rel)
    if (!full.startsWith(DIST_DIR) || !existsSync(full)) {
      res.writeHead(404)
      res.end('Not found')
      return
    }
    res.writeHead(200, { 'Content-Type': mimeTypes[extname(full)] || 'application/octet-stream' })
    res.end(readFileSync(full))
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number }
      resolve({
        url: `http://127.0.0.1:${addr.port}/panel.html`,
        close: () => new Promise<void>((done) => server.close(() => done()))
      })
    })
  })
}

test('verifies built panel UI: inline Enable checks, progress/failure/retry, persistence, distinct states, network-only main list & detail HTTP codes, i18n/themes/wide/narrow', async () => {
  assert.ok(existsSync(join(DIST_DIR, 'panel.html')), 'Run npm run build before UI tests')
  mkdirSync(SHOTS_DIR, { recursive: true })

  const { chromium } = loadPlaywright()
  const server = await startStaticServer()
  let browser: { close(): Promise<void>; newContext: Function } | null = null

  try {
    browser = await chromium.launch({
      headless: true,
      executablePath:
        CHROMIUM_EXECUTABLE && existsSync(CHROMIUM_EXECUTABLE) ? CHROMIUM_EXECUTABLE : undefined
    })

    const context = await browser!.newContext({ viewport: { width: 1180, height: 860 } })
    const page = await context.newPage()

    const initialFixture = createFixtureState(Date.now(), { stale: true })

    await page.addInitScript((seedState: MonitorStatePayload) => {
      const STORAGE_KEY = '__netcheck_ui_test_state__'
      const savedRaw = sessionStorage.getItem(STORAGE_KEY)
      let current: MonitorStatePayload = savedRaw ? JSON.parse(savedRaw) : structuredClone(seedState)
      const saveState = () => {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(current))
      }

      const listeners: Array<(s: MonitorStatePayload) => void> = []
      const notify = () => {
        saveState()
        for (const fn of listeners) fn(structuredClone(current))
      }

      const controls = {
        failNextEnable: false,
        failNextRemoteProbe: false,
        holdNextRemoteProbe: false,
        releaseRemoteProbe: null as null | (() => void),
        updateSettingsCalls: 0,
        remoteProbeCalls: 0
      }

      ;(window as unknown as Record<string, unknown>).__TEST_CONTROLS__ = controls

      ;(window as unknown as Record<string, unknown>).__NETCHECK_BRIDGE__ = {
        getHostLocale: () => 'zh-CN',
        getInitialTheme: () => 'light',
        onThemeChange: () => ({ dispose() {} }),
        onStateUpdated: (fn: (s: MonitorStatePayload) => void) => {
          listeners.push(fn)
          return { dispose() {} }
        },
        getState: async () => structuredClone(current),
        updateSettings: async (patch: Partial<MonitorStatePayload['settings']>) => {
          controls.updateSettingsCalls += 1
          if (controls.failNextEnable && patch.enabledRemoteProbeMachineIds) {
            controls.failNextEnable = false
            throw new Error('storage_write_failed')
          }
          const nextSettings = { ...current.settings, ...patch }
          const enabledSet = new Set(nextSettings.enabledRemoteProbeMachineIds)
          const prevEnabled = new Set(current.settings.enabledRemoteProbeMachineIds)
          const machines = current.machines.map((m) => {
            if (
              m.kind === 'paired-runtime' &&
              m.connected !== false &&
              m.capability.code !== 'remote-windows-unsupported'
            ) {
              const isOn = enabledSet.has(m.id)
              return {
                ...m,
                capability: {
                  supported: isOn,
                  canOptInRemote: true,
                  code: isOn ? 'paired-remote-enabled' : 'paired-remote-opt-in'
                },
                evidence: {
                  ...m.evidence,
                  probeSource: {
                    kind: isOn ? 'paired-orca-remote-terminal' : 'paired-remote-opt-in-disabled'
                  }
                }
              }
            }
            return m
          })
          const nextProbes = { ...current.probesByMachine }
          const nextErrors = { ...current.remoteErrorsByMachine }
          const nextEgress = nextSettings.enablePublicEgressLookup ? { ...current.egressByMachine } : {}
          for (const oldId of prevEnabled) {
            if (!enabledSet.has(oldId)) {
              delete nextProbes[oldId]
              delete nextErrors[oldId]
              delete nextEgress[oldId]
            }
          }
          current = {
            ...current,
            machines: machines as MonitorStatePayload['machines'],
            settings: nextSettings,
            probesByMachine: nextProbes,
            remoteErrorsByMachine: nextErrors,
            egressByMachine: nextEgress
          }
          notify()
          return structuredClone(current)
        },
        probeServices: async (input: { machineId: string }) => {
          const freshTs = Date.now()
          if (input.machineId !== 'local' && input.machineId !== 'all') {
            controls.remoteProbeCalls += 1
            if (controls.holdNextRemoteProbe) {
              controls.holdNextRemoteProbe = false
              await new Promise<void>((resolve) => {
                controls.releaseRemoteProbe = resolve
              })
              controls.releaseRemoteProbe = null
            }
            if (controls.failNextRemoteProbe) {
              controls.failNextRemoteProbe = false
              const errRec = {
                machineId: input.machineId,
                code: 'timeout' as const,
                checkedAt: freshTs,
                detail: 'remote_probe_timeout'
              }
              current = {
                ...current,
                generatedAt: freshTs,
                remoteErrorsByMachine: {
                  ...current.remoteErrorsByMachine,
                  [input.machineId]: errRec
                }
              }
              notify()
              return {
                state: structuredClone(current),
                results: [],
                remoteErrors: [errRec]
              }
            }

            const remoteProbes = {
              github: {
                machineId: input.machineId,
                targetId: 'github' as const,
                targetName: 'GitHub',
                targetHost: 'api.github.com',
                batchId: current.lastBatchId,
                checkedAt: freshTs,
                directConnection: true as const,
                resolvedFamily: 'IPv4' as const,
                status: 'reachable' as const,
                attempts: 3,
                reachableCount: 3,
                successRate: 100,
                avgLatencyMs: 52,
                minLatencyMs: 48,
                maxLatencyMs: 56,
                rangeMs: 8,
                avgSegments: { dnsMs: 4, tcpMs: 11, tlsMs: 18, ttfbMs: 19, totalMs: 52 },
                latestHttpStatus: 200,
                errorCategory: null,
                samples: [
                  {
                    attempt: 1,
                    outcome: 'ok' as const,
                    networkReachable: true,
                    httpStatus: 200,
                    resolvedFamily: 'IPv4' as const,
                    segments: { dnsMs: 4, tcpMs: 11, tlsMs: 18, ttfbMs: 19, totalMs: 52 },
                    latencyMs: 52,
                    errorCategory: null,
                    errorCode: null
                  }
                ]
              },
              openai: {
                machineId: input.machineId,
                targetId: 'openai' as const,
                targetName: 'OpenAI',
                targetHost: 'api.openai.com',
                batchId: current.lastBatchId,
                checkedAt: freshTs,
                directConnection: true as const,
                resolvedFamily: 'IPv4' as const,
                status: 'auth_response' as const,
                attempts: 3,
                reachableCount: 3,
                successRate: 100,
                avgLatencyMs: 89,
                minLatencyMs: 82,
                maxLatencyMs: 96,
                rangeMs: 14,
                avgSegments: { dnsMs: 6, tcpMs: 19, tlsMs: 30, ttfbMs: 34, totalMs: 89 },
                latestHttpStatus: 401,
                errorCategory: null,
                samples: [
                  {
                    attempt: 1,
                    outcome: 'auth_response' as const,
                    networkReachable: true,
                    httpStatus: 401,
                    resolvedFamily: 'IPv4' as const,
                    segments: { dnsMs: 6, tcpMs: 19, tlsMs: 30, ttfbMs: 34, totalMs: 89 },
                    latencyMs: 89,
                    errorCategory: null,
                    errorCode: null
                  }
                ]
              },
              anthropic: {
                machineId: input.machineId,
                targetId: 'anthropic' as const,
                targetName: 'Anthropic',
                targetHost: 'api.anthropic.com',
                batchId: current.lastBatchId,
                checkedAt: freshTs,
                directConnection: true as const,
                resolvedFamily: 'IPv4' as const,
                status: 'auth_response' as const,
                attempts: 3,
                reachableCount: 3,
                successRate: 100,
                avgLatencyMs: 95,
                minLatencyMs: 90,
                maxLatencyMs: 101,
                rangeMs: 11,
                avgSegments: { dnsMs: 7, tcpMs: 20, tlsMs: 32, ttfbMs: 36, totalMs: 95 },
                latestHttpStatus: 401,
                errorCategory: null,
                samples: [
                  {
                    attempt: 1,
                    outcome: 'auth_response' as const,
                    networkReachable: true,
                    httpStatus: 401,
                    resolvedFamily: 'IPv4' as const,
                    segments: { dnsMs: 7, tcpMs: 20, tlsMs: 32, ttfbMs: 36, totalMs: 95 },
                    latencyMs: 95,
                    errorCategory: null,
                    errorCode: null
                  }
                ]
              },
              gemini: {
                machineId: input.machineId,
                targetId: 'gemini' as const,
                targetName: 'Gemini',
                targetHost: 'generativelanguage.googleapis.com',
                batchId: current.lastBatchId,
                checkedAt: freshTs,
                directConnection: true as const,
                resolvedFamily: 'IPv4' as const,
                status: 'access_refused' as const,
                attempts: 3,
                reachableCount: 3,
                successRate: 100,
                avgLatencyMs: 47,
                minLatencyMs: 44,
                maxLatencyMs: 52,
                rangeMs: 8,
                avgSegments: { dnsMs: 4, tcpMs: 10, tlsMs: 16, ttfbMs: 17, totalMs: 47 },
                latestHttpStatus: 403,
                errorCategory: null,
                samples: [
                  {
                    attempt: 1,
                    outcome: 'access_refused' as const,
                    networkReachable: true,
                    httpStatus: 403,
                    resolvedFamily: 'IPv4' as const,
                    segments: { dnsMs: 4, tcpMs: 10, tlsMs: 16, ttfbMs: 17, totalMs: 47 },
                    latencyMs: 47,
                    errorCategory: null,
                    errorCode: null
                  }
                ]
              }
            }
            const nextErrors = { ...current.remoteErrorsByMachine }
            delete nextErrors[input.machineId]
            current = {
              ...current,
              generatedAt: freshTs,
              remoteErrorsByMachine: nextErrors,
              egressByMachine: current.settings.enablePublicEgressLookup
                ? {
                    ...current.egressByMachine,
                    [input.machineId]: {
                      machineId: input.machineId,
                      providerId: 'ipinfo',
                      providerName: 'IPinfo',
                      providerEndpoint: 'https://ipinfo.io/json',
                      fallbackUsed: false,
                      checkedAt: freshTs,
                      ip: '203.0.113.55',
                      region: 'JP · Tokyo',
                      isp: 'Tokyo Cloud',
                      errorCode: null,
                      errorDetail: null
                    }
                  }
                : {},
              probesByMachine: {
                ...current.probesByMachine,
                [input.machineId]: remoteProbes
              }
            }
            notify()
            return {
              state: structuredClone(current),
              results: Object.values(remoteProbes)
            }
          }

          const nextBatch = 'batch-retest-1'
          current = {
            ...current,
            generatedAt: freshTs,
            lastBatchId: nextBatch,
            lastBatchCheckedAt: freshTs,
            probesByMachine: {
              ...current.probesByMachine,
              local: {
                ...current.probesByMachine.local,
                github: {
                  ...current.probesByMachine.local!.github!,
                  batchId: nextBatch,
                  checkedAt: freshTs,
                  avgLatencyMs: 76
                },
                openai: {
                  ...current.probesByMachine.local!.openai!,
                  batchId: nextBatch,
                  checkedAt: freshTs,
                  avgLatencyMs: 109
                },
                anthropic: {
                  ...current.probesByMachine.local!.anthropic!,
                  batchId: nextBatch,
                  checkedAt: freshTs,
                  status: 'auth_response',
                  resolvedFamily: 'IPv4',
                  reachableCount: 3,
                  successRate: 100,
                  avgLatencyMs: 142,
                  minLatencyMs: 135,
                  maxLatencyMs: 151,
                  rangeMs: 16,
                  avgSegments: { dnsMs: 11, tcpMs: 28, tlsMs: 49, ttfbMs: 54, totalMs: 142 },
                  latestHttpStatus: 401,
                  errorCategory: null,
                  samples: [
                    {
                      attempt: 1,
                      outcome: 'auth_response',
                      networkReachable: true,
                      httpStatus: 401,
                      resolvedFamily: 'IPv4',
                      segments: { dnsMs: 11, tcpMs: 28, tlsMs: 49, ttfbMs: 54, totalMs: 142 },
                      latencyMs: 142,
                      errorCategory: null,
                      errorCode: null
                    }
                  ]
                },
                gemini: {
                  ...current.probesByMachine.local!.gemini!,
                  batchId: nextBatch,
                  checkedAt: freshTs,
                  avgLatencyMs: 61
                }
              }
            }
          }
          notify()
          return {
            state: structuredClone(current),
            results: Object.values(current.probesByMachine.local!)
          }
        },
        lookupEgress: async () => {
          const freshTs = Date.now()
          const egress = {
            machineId: 'local',
            providerId: 'ipinfo' as const,
            providerName: 'IPinfo',
            providerEndpoint: 'https://ipinfo.io/json',
            fallbackUsed: false,
            checkedAt: freshTs,
            ip: '198.51.100.24',
            region: 'US · San Jose',
            isp: 'Example Transit ISP',
            errorCode: null,
            errorDetail: null
          }
          current = {
            ...current,
            egressByMachine: { ...current.egressByMachine, local: egress }
          }
          notify()
          return { state: structuredClone(current), result: egress }
        }
      }
      ;(window as unknown as Record<string, unknown>).__PUSH_CLEANUP_WARNING__ = () => {
        current = {
          ...current,
          remoteCleanupWarningsByMachine: {
            'runtime:dev-tokyo': {
              machineId: 'runtime:dev-tokyo',
              terminalTitle: 'NetCheck Probe 0123456789abcdef01234567',
              checkedAt: Date.now(),
              detail: 'close_failed'
            }
          }
        }
        notify()
      }
    }, initialFixture)

    await page.goto(server.url, { waitUntil: 'networkidle' })
    await page.waitForSelector('table')

    // 1. Main list network-only display + relative time + short connection labels:
    //    - GitHub (200/403/200), OpenAI (401), Gemini (403/429/503) MUST show clean latency (NO HTTP codes!)
    //    - Anthropic (real timeout) MUST show warn "超时" and be the ONLY issue in top summary
    //    - Top-right shows relative updated time ("15 分钟前更新") with absolute time tooltip on focus
    const localRowText = await page.locator('tr[data-machine-row="local"]').innerText()
    assert.match(localRowText, /84\s*ms/)
    assert.match(localRowText, /118\s*ms/)
    assert.match(localRowText, /65\s*ms/)
    assert.match(localRowText, /超时/)
    assert.doesNotMatch(localRowText, /401|403|429|503|HTTP/)
    const summaryText = await page.locator('[data-action="locate-issue"]').innerText()
    assert.match(summaryText, /Anthropic/)
    assert.doesNotMatch(summaryText, /Gemini|OpenAI|401|403|503/)

    const updatedEl = page.locator('[data-testid="batch-checked-at"]')
    assert.match(await updatedEl.innerText(), /15 分钟前更新/)
    await updatedEl.focus()
    await page.waitForSelector('.tip')
    assert.match(await page.locator('.tip').innerText(), /上次全量复测：/)

    // Verify simplified SSH / Orca Relay connection labels in main list
    assert.match(
      await page.locator('tr[data-machine-row="runtime:dev-tokyo"] .machine small').innerText(),
      /^Orca Relay$/
    )
    assert.match(
      await page.locator('tr[data-machine-row="runtime:gpu-seoul"] .machine small').innerText(),
      /^SSH · Tailscale$/
    )
    assert.match(
      await page.locator('tr[data-machine-row="runtime:lab-ready"] .machine small').innerText(),
      /^SSH · 局域网$/
    )

    // 2. Distinct states on wide screen:
    //    - dev-tokyo (paired-remote-opt-in): merged colspan="4" cell with "启用探测" + temp terminal explanation
    //    - lab-ready (enabled, untested): "未检测"
    //    - win-build (unsupported): "不支持"
    //    - archive (offline): "未连接"
    const tokyoCell = page.locator('tr[data-machine-row="runtime:dev-tokyo"] td.optin-cell')
    assert.equal(await tokyoCell.getAttribute('colspan'), '4')
    const tokyoCellText = await tokyoCell.innerText()
    assert.match(tokyoCellText, /启用探测/)
    assert.match(tokyoCellText, /临时终端/)
    assert.equal(
      await page.locator('tr[data-machine-row="runtime:lab-ready"] [data-testid="cell-state-untested"]').count(),
      4
    )
    assert.equal(
      await page.locator('tr[data-machine-row="runtime:win-build"] [data-testid="cell-state-unsupported"]').count(),
      4
    )
    assert.equal(
      await page.locator('tr[data-machine-row="ssh:archive"] [data-testid="cell-state-offline"]').count(),
      4
    )

    // 3. Simplified Apple-Diagnostics-style default detail + collapsed "技术详情":
    //    - Default detail shows short conclusion ("3 个服务有响应，Anthropic 超时") & 4-service strip (NO HTTP codes!)
    //    - Expanding "技术详情" shows GitHub 200/403/200 grouped cleanly as "HTTP 200（2 次）、HTTP 403（1 次）"
    //      and NEVER shows "访问被拒（HTTP 200）", internal IDs, or "Host API 1.10"
    const localRowBtn = page.locator('tr[data-machine-row="local"] button.machine')
    await localRowBtn.focus()
    await page.keyboard.press('Enter')
    await page.waitForSelector('tr[data-detail-for="local"]')
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute('data-action')),
      'toggle-row'
    )
    const detailHeadline = await page.locator('tr[data-detail-for="local"] [data-testid="detail-headline"]').innerText()
    assert.match(detailHeadline, /3 个服务有响应，Anthropic 超时/)
    const stripText = await page.locator('tr[data-detail-for="local"] [data-testid="detail-services-summary"]').innerText()
    assert.match(stripText, /GitHub/)
    assert.match(stripText, /84 ms/)
    assert.doesNotMatch(stripText, /HTTP|401|403|503/)

    await page.click('tr[data-detail-for="local"] details[data-action="toggle-proof"] summary')
    await page.locator('[data-testid="evidence-panel"]').waitFor({ state: 'visible' })
    const ghTechText = await page.locator('[data-testid="tech-service-github"]').innerText()
    assert.match(ghTechText, /网络响应 3\/3/)
    assert.match(ghTechText, /HTTP 200（2 次）、HTTP 403（1 次）/)
    assert.match(ghTechText, /200 \/ 403 \/ 200/)
    assert.doesNotMatch(ghTechText, /访问被拒/)
    const gemTechText = await page.locator('[data-testid="tech-service-gemini"]').innerText()
    assert.match(gemTechText, /HTTP 403（1 次）、HTTP 429（1 次）、HTTP 503（1 次）/)
    const fullDetailText = await page.locator('tr[data-detail-for="local"]').innerText()
    assert.doesNotMatch(fullDetailText, /Host API 1\.10|ssh-1001/)
    await page.screenshot({ path: join(SHOTS_DIR, 'panel-wide-zh-light.png'), fullPage: true })

    // Collapse local row before testing inline opt-in interactions
    await page.click('tr[data-machine-row="local"] button.machine')
    assert.equal(await page.locator('tr[data-detail-for="local"]').count(), 0)

    // 4. Clicking hint inside opt-in cell MUST NOT accidentally expand the row
    await page.click('tr[data-machine-row="runtime:dev-tokyo"] .optin-hint')
    assert.equal(await page.locator('tr[data-detail-for="runtime:dev-tokyo"]').count(), 0)

    // 5. Enable failure -> shows inline error + Retry, does NOT expand row
    await page.evaluate(() => {
      ;(window as unknown as { __TEST_CONTROLS__: { failNextEnable: boolean } }).__TEST_CONTROLS__.failNextEnable = true
    })
    await page.click('tr[data-machine-row="runtime:dev-tokyo"] [data-action="enable-and-probe-remote"]')
    await page.waitForSelector('tr[data-machine-row="runtime:dev-tokyo"] [data-testid="remote-optin-error"]')
    assert.equal(await page.locator('tr[data-detail-for="runtime:dev-tokyo"]').count(), 0)
    assert.match(
      await page.locator('tr[data-machine-row="runtime:dev-tokyo"] td.optin-cell').innerText(),
      /启用失败.*重试/s
    )

    // 6. Retry enable succeeds -> holds in probing state -> duplicate clicks prevented, progress shown,
    //    then probe fails with timeout -> inline error + Retry shown (and gpu-seoul untouched!)
    await page.evaluate(() => {
      const c = (window as unknown as { __TEST_CONTROLS__: { holdNextRemoteProbe: boolean; failNextRemoteProbe: boolean; updateSettingsCalls: number; remoteProbeCalls: number } }).__TEST_CONTROLS__
      c.holdNextRemoteProbe = true
      c.failNextRemoteProbe = true
      c.updateSettingsCalls = 0
      c.remoteProbeCalls = 0
    })
    await page.click('tr[data-machine-row="runtime:dev-tokyo"] [data-action="enable-and-probe-remote"]')
    await page.waitForSelector('tr[data-machine-row="runtime:dev-tokyo"] [data-testid="remote-optin-progress"]')
    // Clicking progress area MUST NOT expand row or duplicate call
    await page.click('tr[data-machine-row="runtime:dev-tokyo"] [data-testid="remote-optin-progress"]')
    assert.equal(await page.locator('tr[data-detail-for="runtime:dev-tokyo"]').count(), 0)
    // Sibling paired host button is disabled while another remote probe is busy
    assert.equal(
      await page.locator('tr[data-machine-row="runtime:gpu-seoul"] [data-action="enable-and-probe-remote"]').isDisabled(),
      true
    )

    // Release held probe -> fails with timeout -> shows inline failure + Retry button
    await page.evaluate(() => {
      const c = (window as unknown as { __TEST_CONTROLS__: { releaseRemoteProbe: (() => void) | null } }).__TEST_CONTROLS__
      c.releaseRemoteProbe?.()
    })
    await page.waitForSelector('tr[data-machine-row="runtime:dev-tokyo"] [data-testid="remote-optin-error"]')
    const countsAfterHold = await page.evaluate(() => {
      const c = (window as unknown as { __TEST_CONTROLS__: { updateSettingsCalls: number; remoteProbeCalls: number } }).__TEST_CONTROLS__
      return { u: c.updateSettingsCalls, p: c.remoteProbeCalls }
    })
    assert.equal(countsAfterHold.u, 1)
    assert.equal(countsAfterHold.p, 1)
    assert.match(
      await page.locator('tr[data-machine-row="runtime:dev-tokyo"] td.optin-cell').innerText(),
      /远端探测超时.*重试/s
    )
    // Capture screenshot of inline error + retry state
    await page.screenshot({ path: join(SHOTS_DIR, 'panel-wide-zh-error-retry.png'), fullPage: true })

    // 7. Keyboard Retry (Enter on Retry button) -> succeeds -> displays 4 real latencies (no HTTP codes in main row!)
    const retryBtn = page.locator('tr[data-machine-row="runtime:dev-tokyo"] [data-action="probe-remote-host"]')
    await retryBtn.focus()
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => {
      const row = document.querySelector('tr[data-machine-row="runtime:dev-tokyo"]')
      return row !== null && /52\s*ms/.test(row.textContent || '')
    })
    assert.equal(await page.locator('tr[data-detail-for="runtime:dev-tokyo"]').count(), 0)
    const tokyoSuccessText = await page.locator('tr[data-machine-row="runtime:dev-tokyo"]').innerText()
    assert.match(tokyoSuccessText, /52\s*ms/)
    assert.match(tokyoSuccessText, /89\s*ms/)
    assert.match(tokyoSuccessText, /47\s*ms/)
    assert.doesNotMatch(tokyoSuccessText, /401|403|HTTP/)
    // Sibling gpu-seoul MUST still show Enable checks button (untouched!)
    assert.equal(
      await page.locator('tr[data-machine-row="runtime:gpu-seoul"] [data-action="enable-and-probe-remote"]').count(),
      1
    )

    // 8. Persistence across reload: dev-tokyo remains enabled with cached latencies; gpu-seoul remains unenabled
    await page.reload({ waitUntil: 'networkidle' })
    await page.waitForSelector('table')
    assert.match(
      await page.locator('tr[data-machine-row="runtime:dev-tokyo"]').innerText(),
      /52\s*ms/
    )
    assert.equal(
      await page.locator('tr[data-machine-row="runtime:gpu-seoul"] [data-action="enable-and-probe-remote"]').count(),
      1
    )

    // 9. Details keep Disable & clear ("停用并清除结果") right in default expanded view -> clicking it disables ONLY dev-tokyo
    await page.click('tr[data-machine-row="runtime:dev-tokyo"] button.machine')
    await page.waitForSelector('tr[data-detail-for="runtime:dev-tokyo"]')
    assert.match(
      await page.locator('tr[data-detail-for="runtime:dev-tokyo"] [data-testid="detail-headline"]').innerText(),
      /dev-tokyo 能连上全部 4 个服务/
    )
    const disableBtn = page.locator(
      'tr[data-detail-for="runtime:dev-tokyo"] [data-action="toggle-remote-probe"][data-enabled="true"]'
    )
    assert.equal(await disableBtn.count(), 1)
    await disableBtn.click()
    // dev-tokyo returns to inline Enable checks button!
    assert.equal(
      await page.locator('tr[data-machine-row="runtime:dev-tokyo"] [data-action="enable-and-probe-remote"]').count(),
      1
    )
    // Close dev-tokyo details before settings/theme tests
    await page.click('tr[data-machine-row="runtime:dev-tokyo"] button.machine')

    // 10. Settings gear popover -> verify Auto-refresh defaults to Off (0), options 5/15/30, persist & switch back to 0 ->
    //     switch to English + Dark -> Escape returns focus to gear
    await page.click('#netcheck-settings-btn')
    await page.waitForSelector('#netcheck-settings-popover')
    assert.equal(await page.locator('#netcheck-auto-refresh').inputValue(), '0')
    await page.screenshot({
      path: join(SHOTS_DIR, 'panel-wide-zh-settings-open.png'),
      fullPage: true
    })

    await page.selectOption('#netcheck-auto-refresh', '15')
    assert.equal(await page.locator('#netcheck-auto-refresh').inputValue(), '15')
    await page.selectOption('#netcheck-auto-refresh', '0')
    await page.selectOption('#netcheck-language', 'en')
    await page.selectOption('#netcheck-appearance', 'dark')
    assert.equal(await page.evaluate(() => document.documentElement.dataset.mode), 'dark')
    assert.equal(await page.evaluate(() => document.documentElement.lang), 'en')

    await page.keyboard.press('Escape')
    assert.equal(await page.locator('#netcheck-settings-popover').count(), 0)
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'netcheck-settings-btn')

    // 11. Retest all recovers Anthropic (401) -> with all services network-reachable, summary turns green (ok)
    //     and top-right shows "Updated just now"
    await page.click('[data-action="retest-all"]')
    const alertBtn = page.locator('[data-action="locate-issue"]')
    assert.match((await alertBtn.getAttribute('class')) ?? '', /\bok\b/)
    const enSummary = await alertBtn.innerText()
    assert.match(enSummary, /reachable over the network/i)
    assert.match(enSummary, /does not verify auth or API availability/i)
    assert.match(await page.locator('[data-testid="batch-checked-at"]').innerText(), /Updated just now/)
    assert.match(
      await page.locator('tr[data-machine-row="runtime:lab-ready"] .machine small').innerText(),
      /^SSH · LAN$/
    )
    assert.match(
      await page.locator('tr[data-machine-row="runtime:dev-tokyo"] td.optin-cell').innerText(),
      /Enable checks/
    )
    assert.match(
      await page.locator('tr[data-machine-row="runtime:dev-tokyo"] td.optin-cell').innerText(),
      /temporary terminal/i
    )
    await page.screenshot({ path: join(SHOTS_DIR, 'panel-wide-en-dark.png'), fullPage: true })

    // 12. Narrow layout (390px EN Dark): Enable checks in Services col, distinct chips for Unsupported & Offline,
    //     badges for Tested & Untested, zero horizontal overflow, NO HTTP status codes in narrow badge tips!
    await page.setViewportSize({ width: 390, height: 840 })
    await page.waitForTimeout(260)
    assert.equal(await page.locator('thead th').count(), 3)
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth
      ),
      false
    )
    const localBadgeTips: string[] = await page
      .locator('tr[data-machine-row="local"] .badge')
      .evaluateAll((els: Element[]) => els.map((el: Element) => el.getAttribute('data-tip') || ''))
    assert.equal(localBadgeTips.length, 4)
    for (const tip of localBadgeTips) {
      assert.doesNotMatch(tip, /HTTP|401|403|429|503/)
    }
    assert.equal(
      await page.locator('tr[data-machine-row="runtime:dev-tokyo"] td.combined.optin-cell [data-action="enable-and-probe-remote"]').count(),
      1
    )
    assert.equal(
      await page.locator('tr[data-machine-row="runtime:lab-ready"] [data-testid="narrow-badges"]').count(),
      1
    )
    assert.equal(
      await page.locator('tr[data-machine-row="runtime:win-build"] [data-testid="narrow-state-unsupported"]').count(),
      1
    )
    assert.equal(
      await page.locator('tr[data-machine-row="ssh:archive"] [data-testid="narrow-state-offline"]').count(),
      1
    )
    // Expand local row on narrow screen -> verify clean summary + collapsed Technical details with HTTP codes
    await page.click('tr[data-machine-row="local"] button.machine')
    await page.waitForSelector('tr[data-detail-for="local"] [data-testid="detail-services-summary"]')
    assert.match(
      await page.locator('tr[data-detail-for="local"] [data-testid="detail-headline"]').innerText(),
      /This Mac \(Demo\) can reach all 4 services/
    )
    await page.screenshot({ path: join(SHOTS_DIR, 'panel-narrow-en-dark.png'), fullPage: true })
    await page.click('tr[data-machine-row="local"] button.machine')

    await page.click('#netcheck-settings-btn')
    await page.waitForSelector('#netcheck-settings-popover')
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth
      ),
      false
    )
    await page.screenshot({
      path: join(SHOTS_DIR, 'panel-narrow-en-settings-open.png'),
      fullPage: true
    })
    await page.keyboard.press('Escape')

    // 13. 360px Chinese light check: zero horizontal overflow + Enable checks in Services column
    await page.click('#netcheck-settings-btn')
    await page.selectOption('#netcheck-language', 'zh-CN')
    await page.selectOption('#netcheck-appearance', 'light')
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 360, height: 840 })
    await page.waitForTimeout(260)
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth
      ),
      false
    )
    await page.screenshot({ path: join(SHOTS_DIR, 'panel-narrow-zh-light.png'), fullPage: true })

    // 14. Failed remote terminal close warning banner renders clearly
    await page.evaluate(() => {
      ;(window as unknown as { __PUSH_CLEANUP_WARNING__: () => void }).__PUSH_CLEANUP_WARNING__()
    })
    await page.waitForSelector('[data-testid="cleanup-warning-banner"]')
    const warnText = await page.locator('[data-testid="cleanup-warning-banner"]').innerText()
    assert.match(warnText, /NetCheck Probe 0123456789abcdef01234567/)
  } finally {
    await browser?.close()
    await server.close()
  }
})

test('verifies stale-only stays green (no orange banner) and auto-refresh obeys visibility, no catch-up burst, and persistence', async () => {
  assert.ok(existsSync(join(DIST_DIR, 'panel.html')), 'Run npm run build before UI tests')
  const { chromium } = loadPlaywright()
  const server = await startStaticServer()
  let browser: { close(): Promise<void>; newContext: Function } | null = null

  try {
    browser = await chromium.launch({
      headless: true,
      executablePath:
        CHROMIUM_EXECUTABLE && existsSync(CHROMIUM_EXECUTABLE) ? CHROMIUM_EXECUTABLE : undefined
    })

    const context = await browser!.newContext({ viewport: { width: 1080, height: 800 } })
    const page = await context.newPage()

    // Fixture with ALL services network-reachable (200/401/403/503) but STALE (15 min old)
    const staleAllOk = createFixtureState(Date.now(), { stale: true })
    staleAllOk.probesByMachine.local!.anthropic = {
      ...staleAllOk.probesByMachine.local!.openai!,
      targetId: 'anthropic',
      targetName: 'Anthropic',
      targetHost: 'api.anthropic.com'
    }

    await page.addInitScript((seedState: MonitorStatePayload) => {
      const STORAGE_KEY = '__netcheck_auto_refresh_test__'
      const savedRaw = sessionStorage.getItem(STORAGE_KEY)
      let current: MonitorStatePayload = savedRaw ? JSON.parse(savedRaw) : structuredClone(seedState)

      // Allow deterministic visibilityState toggling & inspecting active 5-min auto-refresh timer
      let fakeVisibility: DocumentVisibilityState = 'visible'
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => fakeVisibility
      })

      const timers = new Map<number, { fn: () => void; delay: number }>()
      const origSetTimeout = window.setTimeout.bind(window)
      const origClearTimeout = window.clearTimeout.bind(window)
      let nextId = 10000
      ;(window as unknown as { setTimeout: Function }).setTimeout = (fn: () => void, delay = 0) => {
        if (delay >= 60_000) {
          const id = ++nextId
          timers.set(id, { fn, delay })
          return id
        }
        return origSetTimeout(fn, delay)
      }
      ;(window as unknown as { clearTimeout: Function }).clearTimeout = (id: number) => {
        if (timers.has(id)) {
          timers.delete(id)
          return
        }
        origClearTimeout(id)
      }

      let batchCalls = 0
      ;(window as unknown as Record<string, unknown>).__AUTO_CTRL__ = {
        getBatchCalls: () => batchCalls,
        getScheduledLongDelays: () => [...timers.values()].map((t) => t.delay),
        fireScheduledAutoRefresh: () => {
          const entries = [...timers.entries()]
          for (const [id, entry] of entries) {
            timers.delete(id)
            entry.fn()
          }
        },
        setVisibility: (next: DocumentVisibilityState) => {
          fakeVisibility = next
          document.dispatchEvent(new Event('visibilitychange'))
        }
      }

      ;(window as unknown as Record<string, unknown>).__NETCHECK_BRIDGE__ = {
        getHostLocale: () => 'zh-CN',
        getInitialTheme: () => 'light',
        onThemeChange: () => ({ dispose() {} }),
        onStateUpdated: () => ({ dispose() {} }),
        getState: async () => structuredClone(current),
        updateSettings: async (patch: Partial<MonitorStatePayload['settings']>) => {
          current = { ...current, settings: { ...current.settings, ...patch } }
          sessionStorage.setItem(STORAGE_KEY, JSON.stringify(current))
          return structuredClone(current)
        },
        probeServices: async () => {
          batchCalls += 1
          const nowTs = Date.now()
          current = {
            ...current,
            generatedAt: nowTs,
            lastBatchCheckedAt: nowTs,
            lastBatchId: `auto-${batchCalls}`
          }
          sessionStorage.setItem(STORAGE_KEY, JSON.stringify(current))
          return { state: structuredClone(current), results: [] }
        },
        lookupEgress: async () => ({
          state: structuredClone(current),
          result: {
            machineId: 'local',
            providerId: 'ipinfo' as const,
            providerName: 'IPinfo',
            providerEndpoint: 'https://ipinfo.io/json',
            checkedAt: Date.now(),
            ip: '198.51.100.24',
            region: 'US · San Jose',
            isp: 'Example ISP',
            errorCode: null,
            errorDetail: null
          }
        })
      }
    }, staleAllOk)

    await page.goto(server.url, { waitUntil: 'networkidle' })
    await page.waitForSelector('table')

    // 1. Stale-only results MUST stay green (ok), NEVER orange warning banner!
    const alertCls = (await page.locator('[data-action="locate-issue"]').getAttribute('class')) ?? ''
    assert.match(alertCls, /\bok\b/)
    assert.match(await page.locator('[data-testid="batch-checked-at"]').innerText(), /15 分钟前更新/)

    // 2. Auto-refresh defaults to Off -> 0 scheduled timers
    assert.deepEqual(
      await page.evaluate(() =>
        (window as unknown as { __AUTO_CTRL__: { getScheduledLongDelays: () => number[] } }).__AUTO_CTRL__.getScheduledLongDelays()
      ),
      []
    )

    // 3. Enable 5-minute auto-refresh -> schedules exactly one 300000ms timer and persists across reload
    await page.click('#netcheck-settings-btn')
    await page.selectOption('#netcheck-auto-refresh', '5')
    await page.keyboard.press('Escape')
    assert.deepEqual(
      await page.evaluate(() =>
        (window as unknown as { __AUTO_CTRL__: { getScheduledLongDelays: () => number[] } }).__AUTO_CTRL__.getScheduledLongDelays()
      ),
      [300_000]
    )

    await page.reload({ waitUntil: 'networkidle' })
    await page.waitForSelector('table')
    assert.deepEqual(
      await page.evaluate(() =>
        (window as unknown as { __AUTO_CTRL__: { getScheduledLongDelays: () => number[] } }).__AUTO_CTRL__.getScheduledLongDelays()
      ),
      [300_000]
    )

    // 4. Hide panel -> timer cleared immediately; restore -> does NOT burst catch-up runs (batchCalls stays 0, 1 fresh timer scheduled)
    await page.evaluate(() => {
      ;(window as unknown as { __AUTO_CTRL__: { setVisibility: (v: string) => void } }).__AUTO_CTRL__.setVisibility('hidden')
    })
    assert.deepEqual(
      await page.evaluate(() =>
        (window as unknown as { __AUTO_CTRL__: { getScheduledLongDelays: () => number[] } }).__AUTO_CTRL__.getScheduledLongDelays()
      ),
      []
    )
    await page.evaluate(() => {
      ;(window as unknown as { __AUTO_CTRL__: { setVisibility: (v: string) => void } }).__AUTO_CTRL__.setVisibility('visible')
    })
    assert.equal(
      await page.evaluate(() =>
        (window as unknown as { __AUTO_CTRL__: { getBatchCalls: () => number } }).__AUTO_CTRL__.getBatchCalls()
      ),
      0
    )
    assert.deepEqual(
      await page.evaluate(() =>
        (window as unknown as { __AUTO_CTRL__: { getScheduledLongDelays: () => number[] } }).__AUTO_CTRL__.getScheduledLongDelays()
      ),
      [300_000]
    )

    // 5. Firing scheduled tick executes batch probe once and updates top-right to "刚刚更新"
    await page.evaluate(() => {
      ;(window as unknown as { __AUTO_CTRL__: { fireScheduledAutoRefresh: () => void } }).__AUTO_CTRL__.fireScheduledAutoRefresh()
    })
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="batch-checked-at"]')
      return el !== null && /刚刚更新/.test(el.textContent || '')
    })
    assert.equal(
      await page.evaluate(() =>
        (window as unknown as { __AUTO_CTRL__: { getBatchCalls: () => number } }).__AUTO_CTRL__.getBatchCalls()
      ),
      1
    )
  } finally {
    await browser?.close()
    await server.close()
  }
})
