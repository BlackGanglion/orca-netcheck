import assert from 'node:assert/strict'
import test from 'node:test'
import { BusyConflictError, ProbeScheduler, RateLimitError } from '../src/worker/scheduler.ts'

test('enforces max concurrency of 2 and single-flight lock', async () => {
  let clock = 10_000
  const scheduler = new ProbeScheduler({
    maxConcurrency: 2,
    batchCooldownMs: 10_000,
    targetCooldownMs: 10_000,
    now: () => clock
  })

  let active = 0
  let peak = 0

  const firstRun = scheduler.runProbes(
    ['github', 'openai', 'anthropic', 'gemini'],
    (id) => id,
    true,
    async (id) => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 25))
      active -= 1
      return id.toUpperCase()
    }
  )

  await assert.rejects(
    () =>
      scheduler.runProbes(
        ['github'],
        (id) => id,
        false,
        async (id) => id
      ),
    BusyConflictError
  )

  const results = await firstRun
  assert.equal(peak, 2)
  assert.deepEqual(results, ['GITHUB', 'OPENAI', 'ANTHROPIC', 'GEMINI'])

  // Immediate retry hits cooldown
  await assert.rejects(
    () =>
      scheduler.runProbes(
        ['github'],
        (id) => id,
        true,
        async (id) => id
      ),
    RateLimitError
  )

  // Advancing past cooldown succeeds
  clock += 10_001
  const second = await scheduler.runProbes(
    ['github'],
    (id) => id,
    false,
    async (id) => id
  )
  assert.deepEqual(second, ['github'])
})

test('enforces 5-minute run budget and cancelAll aborts active signal', async () => {
  let clock = 50_000
  const scheduler = new ProbeScheduler({
    batchCooldownMs: 0,
    targetCooldownMs: 0,
    egressCooldownMs: 0,
    budgetWindowMs: 300_000,
    maxRunsPerWindow: 2,
    now: () => clock
  })

  await scheduler.runEgress(async () => 'ok1')
  clock += 1000
  await scheduler.runEgress(async () => 'ok2')
  clock += 1000
  await assert.rejects(() => scheduler.runEgress(async () => 'ok3'), RateLimitError)

  // Advance beyond window
  clock += 300_001
  let aborted = false
  const pending = scheduler.runEgress(async (signal) => {
    await new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => {
        aborted = true
        resolve()
      })
    })
    return 'cancelled'
  })
  scheduler.cancelAll()
  await pending
  assert.equal(aborted, true)
})
