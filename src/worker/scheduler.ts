import type { CooldownSnapshot } from '../shared/types'

export type SchedulerConfig = {
  maxConcurrency: number
  targetCooldownMs: number
  batchCooldownMs: number
  egressCooldownMs: number
  budgetWindowMs: number
  maxRunsPerWindow: number
  now?: () => number
}

export class RateLimitError extends Error {
  readonly code = 'rate_limited'
  readonly retryAfterMs: number

  constructor(retryAfterMs: number) {
    super(`Rate limited; retry after ${retryAfterMs} ms`)
    this.name = 'RateLimitError'
    this.retryAfterMs = retryAfterMs
  }
}

export class BusyConflictError extends Error {
  readonly code = 'conflict'

  constructor(message = 'A probe run is already in progress') {
    super(message)
    this.name = 'BusyConflictError'
  }
}

const DEFAULT_CONFIG: SchedulerConfig = {
  maxConcurrency: 2,
  targetCooldownMs: 10_000,
  batchCooldownMs: 10_000,
  egressCooldownMs: 10_000,
  budgetWindowMs: 5 * 60 * 1000,
  maxRunsPerWindow: 12
}

/** Enforces manual-trigger cooldowns, 5-minute run budget, single-flight safety, and concurrency cap. */
export class ProbeScheduler {
  private readonly config: SchedulerConfig
  private readonly now: () => number
  private inFlightProbe = false
  private inFlightEgress = false
  private lastBatchAt = 0
  private lastEgressAt = 0
  private readonly lastTargetAt = new Map<string, number>()
  private readonly recentRunTimestamps: number[] = []
  private readonly activeControllers = new Set<AbortController>()
  private readonly activeEgressControllers = new Set<AbortController>()

  constructor(overrides?: Partial<SchedulerConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...overrides }
    this.now = overrides?.now ?? (() => Date.now())
  }

  private pruneBudget(nowMs: number): void {
    const cutoff = nowMs - this.config.budgetWindowMs
    while (this.recentRunTimestamps.length > 0 && this.recentRunTimestamps[0]! < cutoff) {
      this.recentRunTimestamps.shift()
    }
  }

  private checkBudget(nowMs: number): number {
    this.pruneBudget(nowMs)
    if (this.recentRunTimestamps.length < this.config.maxRunsPerWindow) {
      return 0
    }
    const oldest = this.recentRunTimestamps[0]!
    return Math.max(0, oldest + this.config.budgetWindowMs - nowMs)
  }

  getCooldownSnapshot(targetIds: readonly string[]): CooldownSnapshot {
    const nowMs = this.now()
    const budgetRetry = this.checkBudget(nowMs)
    const batchCooldown = Math.max(0, this.lastBatchAt + this.config.batchCooldownMs - nowMs)
    const egressCooldown = Math.max(0, this.lastEgressAt + this.config.egressCooldownMs - nowMs)

    const byTargetRetryAfterMs: Record<string, number> = {}
    for (const targetId of targetIds) {
      const last = this.lastTargetAt.get(targetId) ?? 0
      const targetWait = Math.max(0, last + this.config.targetCooldownMs - nowMs)
      byTargetRetryAfterMs[targetId] = Math.max(budgetRetry, targetWait)
    }

    return {
      egressRetryAfterMs: Math.max(budgetRetry, egressCooldown),
      batchProbeRetryAfterMs: Math.max(budgetRetry, batchCooldown),
      byTargetRetryAfterMs
    }
  }

  async runBatchOperation<TResult>(
    options: { keys: readonly string[]; isBatch: boolean },
    worker: (signal: AbortSignal) => Promise<TResult>,
    outerSignal?: AbortSignal
  ): Promise<TResult> {
    if (this.inFlightProbe) {
      throw new BusyConflictError('Probe batch already running')
    }

    const nowMs = this.now()
    const budgetWait = this.checkBudget(nowMs)
    if (budgetWait > 0) {
      throw new RateLimitError(budgetWait)
    }

    if (options.isBatch) {
      const wait = Math.max(0, this.lastBatchAt + this.config.batchCooldownMs - nowMs)
      if (wait > 0) {
        throw new RateLimitError(wait)
      }
    } else {
      let maxTargetWait = 0
      for (const key of options.keys) {
        const last = this.lastTargetAt.get(key) ?? 0
        maxTargetWait = Math.max(maxTargetWait, last + this.config.targetCooldownMs - nowMs)
      }
      if (maxTargetWait > 0) {
        throw new RateLimitError(maxTargetWait)
      }
    }

    this.inFlightProbe = true
    const controller = new AbortController()
    this.activeControllers.add(controller)
    const onOuterAbort = (): void => controller.abort()
    outerSignal?.addEventListener('abort', onOuterAbort, { once: true })

    try {
      const result = await worker(controller.signal)

      if (!controller.signal.aborted) {
        const finishedAt = this.now()
        this.recentRunTimestamps.push(finishedAt)
        if (options.isBatch) {
          this.lastBatchAt = finishedAt
        }
        for (const key of options.keys) {
          this.lastTargetAt.set(key, finishedAt)
        }
      }

      return result
    } finally {
      outerSignal?.removeEventListener('abort', onOuterAbort)
      this.activeControllers.delete(controller)
      this.inFlightProbe = false
    }
  }

  async runProbes<TItem, TResult>(
    items: readonly TItem[],
    getKey: (item: TItem) => string,
    isBatch: boolean,
    worker: (item: TItem, signal: AbortSignal) => Promise<TResult>,
    outerSignal?: AbortSignal
  ): Promise<TResult[]> {
    return this.runBatchOperation(
      { keys: items.map(getKey), isBatch },
      async (signal) => {
        const results = Array.from<TResult>({ length: items.length })
        let cursor = 0
        const concurrency = Math.max(1, Math.min(this.config.maxConcurrency, items.length))

        const runWorker = async (): Promise<void> => {
          while (cursor < items.length) {
            const idx = cursor
            cursor += 1
            const item = items[idx]!
            results[idx] = await worker(item, signal)
          }
        }

        await Promise.all(Array.from({ length: concurrency }, () => runWorker()))
        return results
      },
      outerSignal
    )
  }

  async runEgress<TResult>(
    worker: (signal: AbortSignal) => Promise<TResult>,
    outerSignal?: AbortSignal
  ): Promise<TResult> {
    if (this.inFlightEgress) {
      throw new BusyConflictError('Egress lookup already running')
    }
    const nowMs = this.now()
    const budgetWait = this.checkBudget(nowMs)
    if (budgetWait > 0) {
      throw new RateLimitError(budgetWait)
    }
    const wait = Math.max(0, this.lastEgressAt + this.config.egressCooldownMs - nowMs)
    if (wait > 0) {
      throw new RateLimitError(wait)
    }

    this.inFlightEgress = true
    const controller = new AbortController()
    this.activeControllers.add(controller)
    this.activeEgressControllers.add(controller)
    const onOuterAbort = (): void => controller.abort()
    outerSignal?.addEventListener('abort', onOuterAbort, { once: true })

    try {
      const result = await worker(controller.signal)
      const finishedAt = this.now()
      this.lastEgressAt = finishedAt
      this.recentRunTimestamps.push(finishedAt)
      return result
    } finally {
      outerSignal?.removeEventListener('abort', onOuterAbort)
      this.activeControllers.delete(controller)
      this.activeEgressControllers.delete(controller)
      this.inFlightEgress = false
    }
  }

  cancelEgress(): void {
    for (const controller of this.activeEgressControllers) {
      controller.abort()
    }
    this.activeEgressControllers.clear()
  }

  cancelAll(): void {
    for (const controller of this.activeControllers) {
      controller.abort()
    }
    this.activeControllers.clear()
    this.activeEgressControllers.clear()
  }
}
