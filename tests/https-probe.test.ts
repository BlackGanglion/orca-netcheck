import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import https from 'node:https'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  formatHttpStatusSummary,
  formatRelativeUpdateTime,
  formatSampleSequence
} from '../src/i18n/format.ts'
import type { ServiceTargetMeta } from '../src/shared/services.ts'
import {
  aggregateProbeSamples,
  classifyHttpStatusOutcome,
  probeHttpsService,
  runSingleHttpsAttempt
} from '../src/worker/https-probe.ts'

function generateSelfSignedCert(): { key: Buffer; cert: Buffer; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'netcheck-cert-'))
  const keyPath = join(dir, 'key.pem')
  const certPath = join(dir, 'cert.pem')
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1'
    ],
    { stdio: 'ignore' }
  )
  return {
    key: readFileSync(keyPath),
    cert: readFileSync(certPath),
    cleanup: () => rmSync(dir, { recursive: true, force: true })
  }
}

test('measures real DNS/TCP/TLS/TTFB segments and distinguishes HTTP 200, 401 auth_response, and 403 access_refused', async () => {
  const creds = generateSelfSignedCert()
  let responseStatus = 200
  const seenUserAgents: string[] = []
  const server = https.createServer({ key: creds.key, cert: creds.cert }, (req, res) => {
    if (typeof req.headers['user-agent'] === 'string') {
      seenUserAgents.push(req.headers['user-agent'])
    }
    res.writeHead(responseStatus, { 'Content-Type': 'application/json' })
    res.end('{"ok":true}')
  })

  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as net.AddressInfo
    const target: ServiceTargetMeta = {
      id: 'openai',
      name: 'OpenAI',
      host: '127.0.0.1',
      url: `https://127.0.0.1:${address.port}/v1/models`,
      path: '/v1/models',
      port: address.port
    }

    const okResult = await probeHttpsService('local', target, {
      samples: 2,
      timeoutMs: 3000,
      spacingMs: 20,
      rejectUnauthorized: false
    })
    assert.equal(okResult.status, 'reachable')
    assert.equal(okResult.resolvedFamily, 'IPv4')
    assert.equal(okResult.directConnection, true)
    assert.equal(okResult.latestHttpStatus, 200)
    assert.ok(okResult.avgSegments !== null)

    responseStatus = 401
    const authResult = await probeHttpsService('local', target, {
      samples: 2,
      timeoutMs: 3000,
      spacingMs: 20,
      rejectUnauthorized: false
    })
    assert.equal(authResult.status, 'auth_response')
    assert.equal(authResult.latestHttpStatus, 401)
    assert.equal(authResult.errorCategory, null)

    responseStatus = 403
    const refusedResult = await probeHttpsService('local', target, {
      samples: 2,
      timeoutMs: 3000,
      spacingMs: 20,
      rejectUnauthorized: false
    })
    assert.equal(refusedResult.status, 'access_refused')
    assert.equal(refusedResult.latestHttpStatus, 403)
    assert.equal(refusedResult.errorCategory, null)
    assert.ok(seenUserAgents.length >= 6)
    assert.ok(seenUserAgents.every((ua) => ua === 'Orca-NetCheck/0.1'))
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    creds.cleanup()
  }
})

test('P1-1 regression: settles promptly with timeout on blackholed TCP connect AND TLS stall', async () => {
  const target: ServiceTargetMeta = {
    id: 'anthropic',
    name: 'Anthropic',
    host: '198.51.100.1',
    url: 'https://198.51.100.1/v1/models',
    path: '/v1/models',
    port: 443
  }
  let destroyedCount = 0
  const startedTcp = Date.now()
  const tcpBlackholeSample = await runSingleHttpsAttempt(target, {
    attempt: 1,
    timeoutMs: 220,
    connectTcp: () => {
      const fake = new EventEmitter() as unknown as net.Socket
      let isDestroyed = false
      Object.defineProperty(fake, 'destroyed', { get: () => isDestroyed })
      fake.destroy = () => {
        if (!isDestroyed) {
          isDestroyed = true
          destroyedCount += 1
        }
        return fake
      }
      return fake
    }
  })
  const tcpElapsed = Date.now() - startedTcp
  assert.equal(tcpBlackholeSample.outcome, 'unreachable')
  assert.equal(tcpBlackholeSample.errorCategory, 'timeout')
  assert.equal(tcpBlackholeSample.errorCode, 'PROBE_TIMEOUT')
  assert.equal(destroyedCount, 1)
  assert.ok(tcpElapsed < 1200, `TCP timeout took too long (${tcpElapsed} ms)`)

  const stallSockets: net.Socket[] = []
  const stallServer = net.createServer((socket) => {
    stallSockets.push(socket)
  })
  try {
    await new Promise<void>((resolve) => stallServer.listen(0, '127.0.0.1', resolve))
    const stallPort = (stallServer.address() as net.AddressInfo).port
    const stallTarget: ServiceTargetMeta = {
      id: 'anthropic',
      name: 'Anthropic',
      host: '127.0.0.1',
      url: `https://127.0.0.1:${stallPort}/v1/models`,
      path: '/v1/models',
      port: stallPort
    }

    const startedTls = Date.now()
    const tlsStallSample = await runSingleHttpsAttempt(stallTarget, {
      attempt: 1,
      timeoutMs: 220
    })
    const tlsElapsed = Date.now() - startedTls
    assert.equal(tlsStallSample.outcome, 'unreachable')
    assert.equal(tlsStallSample.errorCategory, 'timeout')
    assert.equal(tlsStallSample.errorCode, 'PROBE_TIMEOUT')
    assert.ok(tlsElapsed < 1200, `TLS timeout took too long (${tlsElapsed} ms)`)
  } finally {
    for (const s of stallSockets) {
      s.destroy()
    }
    await new Promise<void>((resolve) => stallServer.close(() => resolve()))
  }
})

test('Happy Eyeballs regression: falls back to IPv4 when IPv6 is silently blackholed and destroys losing socket', async () => {
  const creds = generateSelfSignedCert()
  const server = https.createServer({ key: creds.key, cert: creds.cert }, (_req, res) => {
    res.writeHead(200)
    res.end('ok')
  })

  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const livePort = (server.address() as net.AddressInfo).port
    const target: ServiceTargetMeta = {
      id: 'github',
      name: 'GitHub',
      host: 'dual.example.test',
      url: `https://dual.example.test:${livePort}/`,
      path: '/',
      port: livePort
    }

    let ipv6Destroyed = false
    const sample = await runSingleHttpsAttempt(target, {
      attempt: 1,
      timeoutMs: 2000,
      fallbackDelayMs: 60,
      rejectUnauthorized: false,
      resolveAddresses: async () => [
        { address: '2001:db8::1', family: 6 },
        { address: '127.0.0.1', family: 4 }
      ],
      connectTcp: (cfg) => {
        if (cfg.family === 6) {
          // Simulate silently dropped IPv6 SYNs (never emits connect or error)
          const fake = new EventEmitter() as unknown as net.Socket
          Object.defineProperty(fake, 'destroyed', { get: () => ipv6Destroyed })
          fake.destroy = () => {
            ipv6Destroyed = true
            return fake
          }
          return fake
        }
        return net.connect(cfg)
      }
    })

    assert.equal(sample.outcome, 'ok')
    assert.equal(sample.resolvedFamily, 'IPv4')
    assert.equal(ipv6Destroyed, true)
    assert.ok(sample.segments !== null)
    // Winning IPv4 tcpMs should reflect IPv4 connect time, not the IPv6 stagger wait
    assert.ok(sample.segments.tcpMs < 150)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    creds.cleanup()
  }
})

test('distinguishes all-503 http_error from partial network failure degraded', () => {
  const target: ServiceTargetMeta = {
    id: 'gemini',
    name: 'Gemini',
    host: 'generativelanguage.googleapis.com',
    url: 'https://generativelanguage.googleapis.com/v1beta/models',
    path: '/v1beta/models',
    port: 443
  }
  const all503 = aggregateProbeSamples('local', target, [
    {
      attempt: 1,
      outcome: 'http_error',
      networkReachable: true,
      httpStatus: 503,
      resolvedFamily: 'IPv4',
      segments: { dnsMs: 8, tcpMs: 16, tlsMs: 24, ttfbMs: 32, totalMs: 80 },
      latencyMs: 80,
      errorCategory: null,
      errorCode: null
    },
    {
      attempt: 2,
      outcome: 'http_error',
      networkReachable: true,
      httpStatus: 503,
      resolvedFamily: 'IPv4',
      segments: { dnsMs: 9, tcpMs: 17, tlsMs: 25, ttfbMs: 39, totalMs: 90 },
      latencyMs: 90,
      errorCategory: null,
      errorCode: null
    }
  ])
  assert.equal(all503.status, 'http_error')
  assert.equal(all503.successRate, 100)
  assert.equal(all503.rangeMs, 10)
  assert.equal(formatHttpStatusSummary(all503), 'HTTP 503')
  assert.equal(classifyHttpStatusOutcome(403).outcome, 'access_refused')
  assert.equal(classifyHttpStatusOutcome(429).networkReachable, true)
  assert.equal(classifyHttpStatusOutcome(503).networkReachable, true)

  // Mixed HTTP status codes across samples MUST all be preserved in summary (never collapsed to latest only)
  const mixedHttp = aggregateProbeSamples('local', target, [
    {
      attempt: 1,
      outcome: 'ok',
      networkReachable: true,
      httpStatus: 200,
      resolvedFamily: 'IPv4',
      segments: { dnsMs: 5, tcpMs: 10, tlsMs: 15, ttfbMs: 20, totalMs: 50 },
      latencyMs: 50,
      errorCategory: null,
      errorCode: null
    },
    {
      attempt: 2,
      outcome: 'rate_limited_http',
      networkReachable: true,
      httpStatus: 429,
      resolvedFamily: 'IPv4',
      segments: { dnsMs: 5, tcpMs: 10, tlsMs: 15, ttfbMs: 25, totalMs: 55 },
      latencyMs: 55,
      errorCategory: null,
      errorCode: null
    },
    {
      attempt: 3,
      outcome: 'http_error',
      networkReachable: true,
      httpStatus: 503,
      resolvedFamily: 'IPv4',
      segments: { dnsMs: 5, tcpMs: 10, tlsMs: 15, ttfbMs: 30, totalMs: 60 },
      latencyMs: 60,
      errorCategory: null,
      errorCode: null
    }
  ])
  assert.equal(mixedHttp.successRate, 100)
  assert.equal(mixedHttp.samples.length, 3)
  assert.equal(formatHttpStatusSummary(mixedHttp, 'en'), 'HTTP 200 (×1), HTTP 429 (×1), HTTP 503 (×1)')
  assert.equal(
    formatHttpStatusSummary(mixedHttp, 'zh-CN'),
    'HTTP 200（1 次）、HTTP 429（1 次）、HTTP 503（1 次）'
  )
  assert.equal(formatSampleSequence(mixedHttp, 'zh-CN'), '200 / 429 / 503')

  // Regression: GitHub 200 / 403 / 200 must report 3/3 network responses and grouped counts (never "refused (HTTP 200)")
  const mixed200403200 = aggregateProbeSamples('local', target, [
    {
      attempt: 1,
      outcome: 'ok',
      networkReachable: true,
      httpStatus: 200,
      resolvedFamily: 'IPv4',
      segments: { dnsMs: 5, tcpMs: 10, tlsMs: 15, ttfbMs: 20, totalMs: 50 },
      latencyMs: 50,
      errorCategory: null,
      errorCode: null
    },
    {
      attempt: 2,
      outcome: 'access_refused',
      networkReachable: true,
      httpStatus: 403,
      resolvedFamily: 'IPv4',
      segments: { dnsMs: 5, tcpMs: 10, tlsMs: 15, ttfbMs: 22, totalMs: 52 },
      latencyMs: 52,
      errorCategory: null,
      errorCode: null
    },
    {
      attempt: 3,
      outcome: 'ok',
      networkReachable: true,
      httpStatus: 200,
      resolvedFamily: 'IPv4',
      segments: { dnsMs: 5, tcpMs: 10, tlsMs: 15, ttfbMs: 18, totalMs: 48 },
      latencyMs: 48,
      errorCategory: null,
      errorCode: null
    }
  ])
  assert.equal(mixed200403200.reachableCount, 3)
  assert.equal(mixed200403200.attempts, 3)
  assert.equal(formatHttpStatusSummary(mixed200403200, 'zh-CN'), 'HTTP 200（2 次）、HTTP 403（1 次）')
  assert.equal(formatHttpStatusSummary(mixed200403200, 'en'), 'HTTP 200 (×2), HTTP 403 (×1)')
  assert.equal(formatSampleSequence(mixed200403200, 'zh-CN'), '200 / 403 / 200')

  // Relative update time formatting check
  const baseNow = 1_700_000_000_000
  assert.equal(formatRelativeUpdateTime(null, 'zh-CN', baseNow), '尚未检测')
  assert.equal(formatRelativeUpdateTime(baseNow - 20_000, 'zh-CN', baseNow), '刚刚更新')
  assert.equal(formatRelativeUpdateTime(baseNow - 11 * 60_000, 'zh-CN', baseNow), '11 分钟前更新')
  assert.equal(formatRelativeUpdateTime(baseNow - 11 * 60_000, 'en', baseNow), 'Updated 11m ago')
  assert.equal(formatRelativeUpdateTime(baseNow - 2 * 3600_000, 'zh-CN', baseNow), '2 小时前更新')

  // Partial network failure + mixed HTTP statuses preserves both degraded status and all received HTTP codes
  const degradedMixed = aggregateProbeSamples('local', target, [
    {
      attempt: 1,
      outcome: 'auth_response',
      networkReachable: true,
      httpStatus: 401,
      resolvedFamily: 'IPv4',
      segments: { dnsMs: 5, tcpMs: 10, tlsMs: 15, ttfbMs: 20, totalMs: 50 },
      latencyMs: 50,
      errorCategory: null,
      errorCode: null
    },
    {
      attempt: 2,
      outcome: 'access_refused',
      networkReachable: true,
      httpStatus: 403,
      resolvedFamily: 'IPv4',
      segments: { dnsMs: 5, tcpMs: 10, tlsMs: 15, ttfbMs: 25, totalMs: 55 },
      latencyMs: 55,
      errorCategory: null,
      errorCode: null
    },
    {
      attempt: 3,
      outcome: 'unreachable',
      networkReachable: false,
      httpStatus: null,
      resolvedFamily: null,
      segments: null,
      latencyMs: null,
      errorCategory: 'timeout',
      errorCode: 'PROBE_TIMEOUT'
    }
  ])
  assert.equal(degradedMixed.status, 'degraded')
  assert.equal(degradedMixed.reachableCount, 2)
  assert.equal(degradedMixed.errorCategory, 'timeout')
  assert.equal(formatHttpStatusSummary(degradedMixed, 'en'), 'HTTP 401 (×1), HTTP 403 (×1)')
  assert.equal(formatSampleSequence(degradedMixed, 'zh-CN'), '401 / 403 / 超时')
})
