import assert from 'node:assert/strict'
import test from 'node:test'
import {
  FALLBACK_EGRESS_PROVIDER,
  lookupPublicEgress,
  parseEgressResponse,
  PRIMARY_EGRESS_PROVIDER
} from '../src/worker/egress.ts'

test('parses IPinfo JSON and Cloudflare Trace strictly using ip + loc only (ignoring colo)', () => {
  const ipinfo = parseEgressResponse(
    'ipinfo',
    JSON.stringify({
      ip: '198.51.100.22',
      country: 'US',
      region: 'California',
      city: 'San Jose',
      org: 'AS7922 Example Cable'
    })
  )
  assert.deepEqual(ipinfo, {
    ip: '198.51.100.22',
    region: 'US · California · San Jose',
    isp: 'AS7922 Example Cable'
  })

  const cf = parseEgressResponse('cloudflare-trace', 'fl=123f\nip=192.0.2.5\nloc=SG\ncolo=SIN\n')
  // Strictly uses `ip` and `loc` only; `colo` MUST NOT be used to infer city
  assert.deepEqual(cf, {
    ip: '192.0.2.5',
    region: 'SG',
    isp: null
  })
})

test('does NOT call Cloudflare fallback when IPinfo succeeds', async () => {
  const calledUrls: string[] = []
  let capturedInit: RequestInit | undefined

  const result = await lookupPublicEgress({
    machineId: 'local',
    fetchImpl: async (url, init) => {
      calledUrls.push(url)
      capturedInit = init
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            ip: '198.51.100.4',
            country: 'US',
            city: 'San Jose',
            org: 'Example ISP'
          })
      }
    }
  })

  assert.deepEqual(calledUrls, [PRIMARY_EGRESS_PROVIDER.endpoint])
  assert.ok(capturedInit)
  assert.equal(capturedInit.method, 'GET')
  assert.equal(capturedInit.credentials, 'omit')
  assert.equal(capturedInit.redirect, 'error')
  assert.equal(result.providerId, 'ipinfo')
  assert.equal(result.fallbackUsed, false)
  assert.equal(result.errorCode, null)
  assert.equal(result.ip, '198.51.100.4')
  assert.equal(result.region, 'US · San Jose')
})

test('falls back sequentially to Cloudflare Trace on IPinfo 429 or timeout, never parallel or third provider', async () => {
  const calls429: string[] = []
  const on429 = await lookupPublicEgress({
    machineId: 'local',
    fetchImpl: async (url) => {
      calls429.push(url)
      if (url === PRIMARY_EGRESS_PROVIDER.endpoint) {
        return { ok: false, status: 429, text: async () => '' }
      }
      return {
        ok: true,
        status: 200,
        text: async () => 'ip=203.0.113.9\nloc=JP\ncolo=NRT\n'
      }
    }
  })
  assert.deepEqual(calls429, [PRIMARY_EGRESS_PROVIDER.endpoint, FALLBACK_EGRESS_PROVIDER.endpoint])
  assert.equal(on429.providerId, 'cloudflare-trace')
  assert.equal(on429.fallbackUsed, true)
  assert.equal(on429.ip, '203.0.113.9')
  assert.equal(on429.region, 'JP')
  assert.equal(on429.isp, null)

  const callsTimeout: string[] = []
  const onTimeout = await lookupPublicEgress({
    machineId: 'local',
    timeoutMs: 1500,
    fetchImpl: async (url) => {
      callsTimeout.push(url)
      if (url === PRIMARY_EGRESS_PROVIDER.endpoint) {
        const err = new Error('timeout') as NodeJS.ErrnoException
        err.code = 'ETIMEDOUT'
        throw err
      }
      return {
        ok: true,
        status: 200,
        text: async () => 'ip=198.51.100.88\nloc=DE\ncolo=FRA\n'
      }
    }
  })
  assert.deepEqual(callsTimeout, [
    PRIMARY_EGRESS_PROVIDER.endpoint,
    FALLBACK_EGRESS_PROVIDER.endpoint
  ])
  assert.equal(onTimeout.providerId, 'cloudflare-trace')
  assert.equal(onTimeout.fallbackUsed, true)
  assert.equal(onTimeout.region, 'DE')
  assert.equal(onTimeout.isp, null)
})

test('does NOT trigger fallback when cancelled, and returns structured error when both providers fail', async () => {
  const callsCancel: string[] = []
  const ac = new AbortController()
  ac.abort()
  const cancelled = await lookupPublicEgress({
    machineId: 'local',
    signal: ac.signal,
    fetchImpl: async (url) => {
      callsCancel.push(url)
      return { ok: true, status: 200, text: async () => '' }
    }
  })
  assert.equal(callsCancel.length, 0)
  assert.equal(cancelled.errorCode, 'cancelled')

  const callsBothFail: string[] = []
  const bothFail = await lookupPublicEgress({
    machineId: 'local',
    fetchImpl: async (url) => {
      callsBothFail.push(url)
      return { ok: false, status: 503, text: async () => '' }
    }
  })
  assert.deepEqual(callsBothFail, [
    PRIMARY_EGRESS_PROVIDER.endpoint,
    FALLBACK_EGRESS_PROVIDER.endpoint
  ])
  assert.equal(bothFail.errorCode, 'http_error')
  assert.equal(bothFail.errorDetail, 'HTTP 503')
  assert.equal(bothFail.ip, null)
})
