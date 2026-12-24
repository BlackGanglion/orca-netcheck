import type { JsonValue, SettingsApi, StorageApi } from 'orca/host'
import {
  FIXED_SERVICE_MAP,
  FIXED_SERVICE_TARGETS,
  isServiceTargetId,
  type ServiceTargetId,
  type ServiceTargetMeta
} from '../shared/services.ts'
import type {
  AppearanceSetting,
  AutoRefreshIntervalMinutes,
  EgressLookupResult,
  HostDiscoveryDiagnostics,
  LanguageSetting,
  LocalNetworkSnapshot,
  LookupEgressOutput,
  MachineInfo,
  MonitorSettings,
  MonitorStatePayload,
  ProbeServicesOutput,
  RemoteCleanupWarningRecord,
  RemoteHostIdentity,
  RemoteProbeErrorRecord,
  ServiceProbeResult,
  UpdateSettingsInput
} from '../shared/types'
import { EGRESS_PROVIDERS, lookupPublicEgress, PRIMARY_EGRESS_PROVIDER } from './egress.ts'
import type { HostDiscoveryResult } from './host-adapter.ts'
import { probeHttpsService, type ProbeExecutionOptions } from './https-probe.ts'
import { readLocalNetworkSnapshot } from './network-interfaces.ts'
import {
  createOrcaRemoteProbeAdapter,
  extractPairedEnvironmentId,
  NETCHECK_PROBE_TITLE_PATTERN,
  type PendingRemoteTerminalRecord,
  type RemoteProbeAdapter
} from './remote-probe-adapter.ts'
import { normalizePlatformName } from './remote-probe-script.ts'
import { BusyConflictError, ProbeScheduler, RateLimitError } from './scheduler.ts'

const STORAGE_STATE_KEY = 'netcheck.cache.v3'
export const STORAGE_EGRESS_OPT_OUT_KEY = 'netcheck.egressOptOut.v1'
const LEGACY_STORAGE_KEYS = ['netcheck.cache.v1', 'netcheck.cache.v2'] as const
const DEFAULT_STALE_THRESHOLD_MS = 10 * 60 * 1000
const DEFAULT_EGRESS_EXPIRY_MS = 30 * 60 * 1000
const PENDING_TERMINAL_MAX_AGE_MS = 24 * 60 * 60 * 1000
const LOCAL_TARGET_CONCURRENCY = 2
const REMOTE_HOST_CONCURRENCY = 4
const DEFAULT_MAX_ALL_BATCH_DURATION_MS = 105_000

const HOST_SETTING_KEYS = new Set<keyof MonitorSettings>([
  'language',
  'appearance',
  'enablePublicEgressLookup',
  'enableTailscaleStatus',
  'probeSampleCount',
  'probeTimeoutMs'
])

export const DEFAULT_SETTINGS: MonitorSettings = {
  language: 'auto',
  appearance: 'auto',
  enablePublicEgressLookup: true,
  enableTailscaleStatus: true,
  enabledRemoteProbeMachineIds: [],
  autoRefreshIntervalMinutes: 0,
  probeSampleCount: 3,
  probeTimeoutMs: 4000
}

/** Public egress results are strictly memory-only (never persisted to disk). */
type PersistedCache = {
  lastBatchId: string | null
  lastBatchCheckedAt: number | null
  enabledRemoteProbeMachineIds: string[]
  autoRefreshIntervalMinutes?: AutoRefreshIntervalMinutes
  pendingRemoteTerminals?: PendingRemoteTerminalRecord[]
  probesByMachine: Record<string, Record<string, ServiceProbeResult>>
  remoteNetworksByMachine: Record<string, LocalNetworkSnapshot>
  remoteIdentityByMachine: Record<string, RemoteHostIdentity>
}

export class RemoteProbeUnavailableError extends Error {
  readonly code = 'not_permitted'
  readonly machineId: string

  constructor(machineId: string, reason = 'cannot be probed from the local plugin worker') {
    super(`Remote machine "${machineId}" ${reason}`)
    this.name = 'RemoteProbeUnavailableError'
    this.machineId = machineId
  }
}

export type MonitorServiceDeps = {
  discoverHosts: (options: {
    enableTailscaleStatus: boolean
    enabledRemoteProbeMachineIds: readonly string[]
    remoteNetworksByMachine?: Readonly<Record<string, LocalNetworkSnapshot>>
  }) => Promise<HostDiscoveryResult>
  readLocalNetwork?: (tailscaleSelfIps?: readonly string[]) => LocalNetworkSnapshot
  probeRunner?: (
    machineId: string,
    target: ServiceTargetMeta,
    options: ProbeExecutionOptions
  ) => Promise<ServiceProbeResult>
  remoteProbeAdapter?: RemoteProbeAdapter
  egressRunner?: typeof lookupPublicEgress
  storage?: Pick<StorageApi, 'get' | 'set'> & Partial<Pick<StorageApi, 'delete'>>
  settings?: Pick<SettingsApi, 'get' | 'set'>
  scheduler?: ProbeScheduler
  staleThresholdMs?: number
  egressExpiryMs?: number
  maxAllBatchDurationMs?: number
  now?: () => number
  onStateChanged?: (state: MonitorStatePayload) => void
}

function normalizeLanguage(value: unknown): LanguageSetting {
  return value === 'zh-CN' || value === 'en' || value === 'auto' ? value : DEFAULT_SETTINGS.language
}

function normalizeAppearance(value: unknown): AppearanceSetting {
  return value === 'light' || value === 'dark' || value === 'auto'
    ? value
    : DEFAULT_SETTINGS.appearance
}

function normalizeInteger(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback
  }
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

function normalizeEnabledRemoteIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  const unique: string[] = []
  for (const item of value) {
    if (
      typeof item === 'string' &&
      extractPairedEnvironmentId(item) !== null &&
      !unique.includes(item)
    ) {
      unique.push(item)
    }
  }
  return unique
}

function normalizePendingTerminals(value: unknown, nowMs: number): PendingRemoteTerminalRecord[] {
  if (!Array.isArray(value)) {
    return []
  }
  const seenTitles = new Set<string>()
  const out: PendingRemoteTerminalRecord[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue
    }
    const rec = item as Record<string, unknown>
    const machineId = typeof rec.machineId === 'string' ? rec.machineId.trim() : ''
    const envId = typeof rec.envId === 'string' ? rec.envId.trim() : ''
    const worktreeSelector =
      typeof rec.worktreeSelector === 'string' ? rec.worktreeSelector.trim() : ''
    const terminalTitle = typeof rec.terminalTitle === 'string' ? rec.terminalTitle.trim() : ''
    const terminalHandle =
      typeof rec.terminalHandle === 'string' && rec.terminalHandle.trim().length > 0
        ? rec.terminalHandle.trim()
        : null
    const createdAt =
      typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt)
        ? Math.trunc(rec.createdAt)
        : nowMs
    const warningDetail =
      typeof rec.warningDetail === 'string' && rec.warningDetail.trim().length > 0
        ? rec.warningDetail.trim()
        : 'shutdown_incomplete'

    if (
      !machineId ||
      !envId ||
      !worktreeSelector ||
      !NETCHECK_PROBE_TITLE_PATTERN.test(terminalTitle) ||
      seenTitles.has(terminalTitle) ||
      nowMs - createdAt > PENDING_TERMINAL_MAX_AGE_MS
    ) {
      continue
    }
    seenTitles.add(terminalTitle)
    // Any pending terminal reloaded from disk is unconfirmed until startup/retry confirms closure
    out.push({
      machineId,
      envId,
      worktreeSelector,
      terminalTitle,
      terminalHandle,
      createdAt,
      unconfirmed: true,
      warningDetail
    })
  }
  return out
}

function normalizeAutoRefreshInterval(value: unknown): AutoRefreshIntervalMinutes {
  return value === 5 || value === 15 || value === 30 ? value : 0
}

export function normalizeSettings(
  raw: Record<string, unknown> | null | undefined
): MonitorSettings {
  return {
    language: normalizeLanguage(raw?.language),
    appearance: normalizeAppearance(raw?.appearance),
    enablePublicEgressLookup:
      typeof raw?.enablePublicEgressLookup === 'boolean'
        ? raw.enablePublicEgressLookup
        : DEFAULT_SETTINGS.enablePublicEgressLookup,
    enableTailscaleStatus:
      typeof raw?.enableTailscaleStatus === 'boolean'
        ? raw.enableTailscaleStatus
        : DEFAULT_SETTINGS.enableTailscaleStatus,
    enabledRemoteProbeMachineIds: normalizeEnabledRemoteIds(raw?.enabledRemoteProbeMachineIds),
    autoRefreshIntervalMinutes: normalizeAutoRefreshInterval(raw?.autoRefreshIntervalMinutes),
    probeSampleCount: normalizeInteger(
      raw?.probeSampleCount,
      DEFAULT_SETTINGS.probeSampleCount,
      2,
      5
    ),
    probeTimeoutMs: normalizeInteger(
      raw?.probeTimeoutMs,
      DEFAULT_SETTINGS.probeTimeoutMs,
      1500,
      10_000
    )
  }
}

async function runWithConcurrency<TItem, TResult>(
  items: readonly TItem[],
  maxConcurrency: number,
  worker: (item: TItem) => Promise<TResult>
): Promise<TResult[]> {
  if (items.length === 0) {
    return []
  }
  const results = Array.from<TResult>({ length: items.length })
  let cursor = 0
  const concurrency = Math.max(1, Math.min(maxConcurrency, items.length))
  const runWorker = async (): Promise<void> => {
    while (cursor < items.length) {
      const idx = cursor
      cursor += 1
      results[idx] = await worker(items[idx]!)
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => runWorker()))
  return results
}

export class MonitorService {
  private readonly deps: MonitorServiceDeps
  private readonly scheduler: ProbeScheduler
  private readonly remoteAdapter: RemoteProbeAdapter
  private readonly now: () => number
  private readonly staleThresholdMs: number
  private readonly egressExpiryMs: number
  private readonly maxAllBatchDurationMs: number
  private initPromise: Promise<void> | null = null
  private batchCounter = 0
  private settings: MonitorSettings = { ...DEFAULT_SETTINGS }
  private settingsReadFailed = false
  private egressOptOutMarker = false
  private egressOptOutReadFailed = false
  private shuttingDown = false
  private machines: MachineInfo[] = []
  private tailscaleSelfIps: string[] = []
  private diagnostics: HostDiscoveryDiagnostics = {
    orcaCliCommand: 'orca',
    environmentsStatus: 'unavailable',
    sshHostsStatus: 'unavailable',
    tailscaleStatus: 'unavailable'
  }
  private lastBatchId: string | null = null
  private lastBatchCheckedAt: number | null = null
  /** Strictly memory-only per-machine egress cache (30-minute TTL, never written to disk). */
  private egressByMachine: Record<string, EgressLookupResult> = {}
  private probesByMachine: Record<string, Record<string, ServiceProbeResult>> = {}
  private remoteNetworksByMachine: Record<string, LocalNetworkSnapshot> = {}
  private remoteIdentityByMachine: Record<string, RemoteHostIdentity> = {}
  private remoteErrorsByMachine: Record<string, RemoteProbeErrorRecord> = {}
  private syntheticCleanupWarningsByMachine: Record<string, RemoteCleanupWarningRecord> = {}
  private readonly pendingRemoteTerminals = new Map<string, PendingRemoteTerminalRecord>()
  private readonly activeProbeTitles = new Set<string>()
  private readonly reconcilePromisesByTitle = new Map<string, Promise<void>>()
  private readonly activeRemoteControllers = new Map<string, Set<AbortController>>()
  private readonly activeRemoteEgressControllers = new Set<AbortController>()
  private readonly activeRemoteRuns = new Set<Promise<unknown>>()

  constructor(deps: MonitorServiceDeps) {
    this.deps = deps
    this.now = deps.now ?? (() => Date.now())
    this.staleThresholdMs = deps.staleThresholdMs ?? DEFAULT_STALE_THRESHOLD_MS
    this.egressExpiryMs = deps.egressExpiryMs ?? DEFAULT_EGRESS_EXPIRY_MS
    this.maxAllBatchDurationMs = deps.maxAllBatchDurationMs ?? DEFAULT_MAX_ALL_BATCH_DURATION_MS
    this.scheduler = deps.scheduler ?? new ProbeScheduler({ now: this.now })
    this.remoteAdapter = deps.remoteProbeAdapter ?? createOrcaRemoteProbeAdapter({ now: this.now })
  }

  private ensureInitialized(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.performInit().catch((error) => {
        this.initPromise = null
        throw error
      })
    }
    return this.initPromise
  }

  private isRemoteMachineEnabled(machineId: string): boolean {
    return this.settings.enabledRemoteProbeMachineIds.includes(machineId)
  }

  private isEgressAllowed(): boolean {
    return (
      !this.settingsReadFailed &&
      !this.egressOptOutReadFailed &&
      !this.egressOptOutMarker &&
      this.settings.enablePublicEgressLookup
    )
  }

  private async readEgressOptOutMarker(): Promise<{ ok: boolean; optedOut: boolean }> {
    if (!this.deps.storage) {
      return { ok: true, optedOut: false }
    }
    try {
      const raw = await this.deps.storage.get(STORAGE_EGRESS_OPT_OUT_KEY)
      return { ok: true, optedOut: raw === true }
    } catch {
      return { ok: false, optedOut: true }
    }
  }

  private async writeEgressOptOutMarker(optedOut: boolean): Promise<boolean> {
    if (!this.deps.storage) {
      return true
    }
    try {
      if (optedOut) {
        await this.deps.storage.set(STORAGE_EGRESS_OPT_OUT_KEY, true)
      } else if (this.deps.storage.delete) {
        await this.deps.storage.delete(STORAGE_EGRESS_OPT_OUT_KEY)
      } else {
        await this.deps.storage.set(STORAGE_EGRESS_OPT_OUT_KEY, false)
      }
      return true
    } catch {
      return false
    }
  }

  private abortRemoteMachineRuns(machineId: string): void {
    const set = this.activeRemoteControllers.get(machineId)
    if (!set) {
      return
    }
    for (const controller of set) {
      controller.abort()
    }
  }

  private abortRemoteEgressRuns(): void {
    for (const controller of this.activeRemoteEgressControllers) {
      controller.abort()
    }
  }

  private async scrubLegacyPersistedEgress(): Promise<void> {
    if (!this.deps.storage) {
      return
    }
    for (const key of LEGACY_STORAGE_KEYS) {
      try {
        const existing = await this.deps.storage.get(key)
        if (existing !== null) {
          if (this.deps.storage.delete) {
            await this.deps.storage.delete(key)
          } else {
            await this.deps.storage.set(key, null)
          }
        }
      } catch {
        // Best-effort cleanup of legacy cache keys
      }
    }
  }

  private buildCleanupWarningsSnapshot(): Record<string, RemoteCleanupWarningRecord> {
    const out: Record<string, RemoteCleanupWarningRecord> = {
      ...this.syntheticCleanupWarningsByMachine
    }
    const grouped = new Map<string, PendingRemoteTerminalRecord[]>()
    for (const rec of this.pendingRemoteTerminals.values()) {
      if (!rec.unconfirmed) {
        continue
      }
      let list = grouped.get(rec.machineId)
      if (!list) {
        list = []
        grouped.set(rec.machineId, list)
      }
      list.push(rec)
    }
    for (const [machineId, list] of grouped) {
      const latest = list.reduce((a, b) => (b.createdAt >= a.createdAt ? b : a))
      out[machineId] = {
        machineId,
        terminalTitle: list.map((r) => r.terminalTitle).join(', '),
        checkedAt: latest.createdAt,
        detail: latest.warningDetail ?? 'cleanup_unconfirmed'
      }
    }
    return out
  }

  /**
   * Reconciles a single unconfirmed self-created terminal record. Deduplicated per title and
   * guarded by `activeProbeTitles` so background startup cleanup never touches an active probe.
   */
  private reconcileOnePendingRecord(
    record: PendingRemoteTerminalRecord,
    timeoutMs = 5000
  ): Promise<void> {
    if (!this.remoteAdapter.reconcilePendingTerminal) {
      return Promise.resolve()
    }
    if (this.activeProbeTitles.has(record.terminalTitle)) {
      return Promise.resolve()
    }
    const existingPromise = this.reconcilePromisesByTitle.get(record.terminalTitle)
    if (existingPromise) {
      return existingPromise
    }

    const task = (async () => {
      const current = this.pendingRemoteTerminals.get(record.terminalTitle)
      if (!current || !current.unconfirmed || this.activeProbeTitles.has(current.terminalTitle)) {
        return
      }
      const outcome = await this.remoteAdapter.reconcilePendingTerminal!(current, { timeoutMs })
      if (this.activeProbeTitles.has(current.terminalTitle)) {
        return
      }
      let changed = false
      if (outcome.confirmedClosed) {
        if (this.pendingRemoteTerminals.delete(current.terminalTitle)) {
          changed = true
        }
      } else {
        const latest = this.pendingRemoteTerminals.get(current.terminalTitle)
        if (latest) {
          latest.unconfirmed = true
          if (outcome.discoveredHandle && !latest.terminalHandle) {
            latest.terminalHandle = outcome.discoveredHandle
            changed = true
          }
          const nextDetail =
            outcome.warning?.detail ?? latest.warningDetail ?? 'cleanup_unconfirmed'
          if (latest.warningDetail !== nextDetail) {
            latest.warningDetail = nextDetail
            changed = true
          }
        }
      }
      if (changed) {
        await this.persistCache()
        if (!this.shuttingDown) {
          this.deps.onStateChanged?.(this.buildStatePayload())
        }
      }
    })()
      .catch(() => undefined)
      .finally(() => {
        this.reconcilePromisesByTitle.delete(record.terminalTitle)
      })

    this.reconcilePromisesByTitle.set(record.terminalTitle, task)
    return task
  }

  private scheduleBackgroundPendingReconciliation(): void {
    if (this.pendingRemoteTerminals.size === 0 || !this.remoteAdapter.reconcilePendingTerminal) {
      return
    }
    const snapshot = [...this.pendingRemoteTerminals.values()].filter(
      (rec) => rec.unconfirmed && !this.activeProbeTitles.has(rec.terminalTitle)
    )
    if (snapshot.length === 0) {
      return
    }
    // Run asynchronously after startup so unreachable/offline hosts never block first paint
    void runWithConcurrency(snapshot, 2, (rec) => this.reconcileOnePendingRecord(rec, 5000))
  }

  private async reconcilePendingForMachine(machineId: string, signal?: AbortSignal): Promise<void> {
    if (!this.remoteAdapter.reconcilePendingTerminal) {
      return
    }
    const pendingForHost = [...this.pendingRemoteTerminals.values()].filter(
      (rec) =>
        rec.machineId === machineId &&
        rec.unconfirmed === true &&
        !this.activeProbeTitles.has(rec.terminalTitle)
    )
    if (pendingForHost.length === 0) {
      return
    }
    const reconcileAll = Promise.all(
      pendingForHost.map((rec) => this.reconcileOnePendingRecord(rec, 4000))
    )
    if (!signal) {
      await reconcileAll
      return
    }
    if (signal.aborted) {
      return
    }
    await Promise.race([
      reconcileAll,
      new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true })
      })
    ])
  }

  private async performInit(): Promise<void> {
    let hostRaw: Record<string, unknown> = {}
    let settingsReadOk = true
    if (this.deps.settings) {
      try {
        const fetched = await this.deps.settings.get()
        if (fetched && typeof fetched === 'object' && !Array.isArray(fetched)) {
          hostRaw = fetched
        } else {
          settingsReadOk = false
        }
      } catch {
        settingsReadOk = false
        hostRaw = {}
      }
    }
    this.settingsReadFailed = !settingsReadOk

    const optOutRead = await this.readEgressOptOutMarker()
    this.egressOptOutReadFailed = !optOutRead.ok

    await this.scrubLegacyPersistedEgress()

    let enabledRemoteIds: string[] = []
    let persistedAutoRefresh: AutoRefreshIntervalMinutes = 0
    let hadLegacyEgressOnDisk = false
    if (this.deps.storage) {
      try {
        const raw = await this.deps.storage.get(STORAGE_STATE_KEY)
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          const rawObj = raw as Record<string, unknown>
          if ('egressByMachine' in rawObj) {
            hadLegacyEgressOnDisk = true
          }
          const cache = rawObj as unknown as Partial<PersistedCache>
          this.lastBatchId = typeof cache.lastBatchId === 'string' ? cache.lastBatchId : null
          this.lastBatchCheckedAt =
            typeof cache.lastBatchCheckedAt === 'number' ? cache.lastBatchCheckedAt : null
          enabledRemoteIds = normalizeEnabledRemoteIds(cache.enabledRemoteProbeMachineIds)
          persistedAutoRefresh = normalizeAutoRefreshInterval(cache.autoRefreshIntervalMinutes)
          const enabledSet = new Set(enabledRemoteIds)

          for (const rec of normalizePendingTerminals(cache.pendingRemoteTerminals, this.now())) {
            this.pendingRemoteTerminals.set(rec.terminalTitle, rec)
          }

          if (cache.probesByMachine?.local) {
            this.probesByMachine.local = cache.probesByMachine.local
          }
          if (cache.probesByMachine) {
            for (const [mid, map] of Object.entries(cache.probesByMachine)) {
              if (mid !== 'local' && enabledSet.has(mid) && map) {
                this.probesByMachine[mid] = map
              }
            }
          }
          if (cache.remoteNetworksByMachine) {
            for (const [mid, net] of Object.entries(cache.remoteNetworksByMachine)) {
              if (enabledSet.has(mid) && net) {
                this.remoteNetworksByMachine[mid] = net
              }
            }
          }
          if (cache.remoteIdentityByMachine) {
            for (const [mid, ident] of Object.entries(cache.remoteIdentityByMachine)) {
              if (enabledSet.has(mid) && ident) {
                this.remoteIdentityByMachine[mid] = ident
              }
            }
          }
        }
      } catch {
        // Ignore corrupted or inaccessible cache
      }
    }

    const rawEgressSetting =
      typeof hostRaw.enablePublicEgressLookup === 'boolean'
        ? hostRaw.enablePublicEgressLookup
        : undefined

    // Independent opt-out marker in storage:own survives corrupt/unreadable settings.json returning `{}`
    if (rawEgressSetting === false) {
      this.egressOptOutMarker = true
      if (!optOutRead.optedOut) {
        await this.writeEgressOptOutMarker(true)
      }
    } else if (rawEgressSetting === true) {
      if (optOutRead.optedOut) {
        const cleared = await this.writeEgressOptOutMarker(false)
        this.egressOptOutMarker = !cleared
      } else {
        this.egressOptOutMarker = false
      }
    } else {
      this.egressOptOutMarker = optOutRead.optedOut
    }

    const normalized = normalizeSettings({
      ...hostRaw,
      enabledRemoteProbeMachineIds: enabledRemoteIds,
      autoRefreshIntervalMinutes: persistedAutoRefresh
    })
    this.settings = {
      ...normalized,
      enablePublicEgressLookup:
        !this.settingsReadFailed &&
        !this.egressOptOutReadFailed &&
        !this.egressOptOutMarker &&
        normalized.enablePublicEgressLookup
    }

    if (hadLegacyEgressOnDisk) {
      await this.persistCache()
    }

    await this.refreshHostCatalog()
    // Reconcile pending self-created terminals in the background so offline hosts never block first paint
    this.scheduleBackgroundPendingReconciliation()
  }

  private async refreshHostCatalog(): Promise<void> {
    const discovered = await this.deps.discoverHosts({
      enableTailscaleStatus: this.settings.enableTailscaleStatus,
      enabledRemoteProbeMachineIds: this.settings.enabledRemoteProbeMachineIds,
      remoteNetworksByMachine: this.remoteNetworksByMachine
    })
    this.machines = discovered.machines
    this.diagnostics = discovered.diagnostics
    this.tailscaleSelfIps = discovered.tailscaleSelfIps
  }

  private pruneExpiredEgress(): void {
    if (!this.isEgressAllowed()) {
      this.egressByMachine = {}
      return
    }
    const nowMs = this.now()
    for (const [mid, entry] of Object.entries(this.egressByMachine)) {
      if (nowMs - entry.checkedAt > this.egressExpiryMs) {
        delete this.egressByMachine[mid]
      }
    }
  }

  private async persistCache(): Promise<void> {
    if (!this.deps.storage) {
      return
    }
    // Public egress IP/region/ISP is intentionally omitted: memory-only per host (never written to disk)
    const enabledSet = new Set(this.settings.enabledRemoteProbeMachineIds)
    const probesToSave: Record<string, Record<string, ServiceProbeResult>> = {}
    if (this.probesByMachine.local) {
      probesToSave.local = this.probesByMachine.local
    }
    const networksToSave: Record<string, LocalNetworkSnapshot> = {}
    const identityToSave: Record<string, RemoteHostIdentity> = {}
    for (const mid of enabledSet) {
      if (this.probesByMachine[mid]) {
        probesToSave[mid] = this.probesByMachine[mid]!
      }
      if (this.remoteNetworksByMachine[mid]) {
        networksToSave[mid] = this.remoteNetworksByMachine[mid]!
      }
      if (this.remoteIdentityByMachine[mid]) {
        identityToSave[mid] = this.remoteIdentityByMachine[mid]!
      }
    }

    const pendingList = [...this.pendingRemoteTerminals.values()]
    const payload: PersistedCache = {
      lastBatchId: this.lastBatchId,
      lastBatchCheckedAt: this.lastBatchCheckedAt,
      enabledRemoteProbeMachineIds: [...this.settings.enabledRemoteProbeMachineIds],
      autoRefreshIntervalMinutes: this.settings.autoRefreshIntervalMinutes,
      ...(pendingList.length > 0 ? { pendingRemoteTerminals: pendingList } : {}),
      probesByMachine: probesToSave,
      remoteNetworksByMachine: networksToSave,
      remoteIdentityByMachine: identityToSave
    }
    try {
      await this.deps.storage.set(STORAGE_STATE_KEY, payload as unknown as JsonValue)
    } catch {
      // Storage failure must not break diagnostics
    }
  }

  private buildStatePayload(): MonitorStatePayload {
    this.pruneExpiredEgress()
    const localNetwork = (this.deps.readLocalNetwork ?? readLocalNetworkSnapshot)(
      this.tailscaleSelfIps
    )
    const targetIds = FIXED_SERVICE_TARGETS.map((t) => t.id)
    return {
      generatedAt: this.now(),
      lastBatchId: this.lastBatchId,
      lastBatchCheckedAt: this.lastBatchCheckedAt,
      staleThresholdMs: this.staleThresholdMs,
      egressExpiryMs: this.egressExpiryMs,
      machines: this.machines,
      discovery: { ...this.diagnostics },
      localNetwork,
      remoteNetworksByMachine: { ...this.remoteNetworksByMachine },
      remoteIdentityByMachine: { ...this.remoteIdentityByMachine },
      remoteErrorsByMachine: { ...this.remoteErrorsByMachine },
      remoteCleanupWarningsByMachine: this.buildCleanupWarningsSnapshot(),
      settings: {
        ...this.settings,
        enablePublicEgressLookup: this.isEgressAllowed(),
        enabledRemoteProbeMachineIds: [...this.settings.enabledRemoteProbeMachineIds]
      },
      providers: [...EGRESS_PROVIDERS],
      targets: [...FIXED_SERVICE_TARGETS],
      egressByMachine: { ...this.egressByMachine },
      probesByMachine: { ...this.probesByMachine },
      cooldowns: this.scheduler.getCooldownSnapshot(targetIds)
    }
  }

  async reloadSettingsFromHost(): Promise<MonitorStatePayload> {
    await this.ensureInitialized()
    const prevTs = this.settings.enableTailscaleStatus
    const prevEgressAllowed = this.isEgressAllowed()
    if (this.deps.settings) {
      try {
        const raw = await this.deps.settings.get()
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          this.settingsReadFailed = false
          const rawEgress =
            typeof raw.enablePublicEgressLookup === 'boolean'
              ? raw.enablePublicEgressLookup
              : undefined
          if (rawEgress === false) {
            this.egressOptOutMarker = true
            await this.writeEgressOptOutMarker(true)
          } else if (rawEgress === true) {
            if (this.egressOptOutMarker || this.egressOptOutReadFailed) {
              const cleared = await this.writeEgressOptOutMarker(false)
              if (cleared) {
                this.egressOptOutMarker = false
                this.egressOptOutReadFailed = false
              }
            }
          }
          const normalized = normalizeSettings({
            ...raw,
            enabledRemoteProbeMachineIds: this.settings.enabledRemoteProbeMachineIds,
            autoRefreshIntervalMinutes: this.settings.autoRefreshIntervalMinutes
          })
          this.settings = {
            ...normalized,
            enablePublicEgressLookup:
              !this.egressOptOutReadFailed &&
              !this.egressOptOutMarker &&
              normalized.enablePublicEgressLookup
          }
        } else {
          this.settingsReadFailed = true
          this.settings = { ...this.settings, enablePublicEgressLookup: false }
        }
      } catch {
        // Fail closed when settings become unreadable
        this.settingsReadFailed = true
        this.settings = { ...this.settings, enablePublicEgressLookup: false }
      }
    }
    if (prevEgressAllowed && !this.isEgressAllowed()) {
      this.scheduler.cancelEgress()
      this.abortRemoteEgressRuns()
      this.egressByMachine = {}
    }
    if (prevTs !== this.settings.enableTailscaleStatus) {
      await this.refreshHostCatalog()
    }
    const state = this.buildStatePayload()
    this.deps.onStateChanged?.(state)
    return state
  }

  async getState(options?: { refreshHosts?: boolean }): Promise<MonitorStatePayload> {
    await this.ensureInitialized()
    if (options?.refreshHosts) {
      await this.refreshHostCatalog()
    }
    return this.buildStatePayload()
  }

  async updateSettings(patch: UpdateSettingsInput): Promise<MonitorStatePayload> {
    await this.ensureInitialized()
    const prev = this.settings
    const next = normalizeSettings({ ...this.settings, ...patch })

    // Conservative opt-out handling: disabling immediately cancels & mirrors marker before settings write
    if (patch.enablePublicEgressLookup === false) {
      this.egressOptOutMarker = true
      this.settings = { ...this.settings, enablePublicEgressLookup: false }
      this.scheduler.cancelEgress()
      this.abortRemoteEgressRuns()
      this.egressByMachine = {}
      await this.writeEgressOptOutMarker(true)
    }

    if (this.deps.settings) {
      const entries = Object.entries(patch) as Array<[keyof MonitorSettings, JsonValue]>
      for (const [key] of entries) {
        if (HOST_SETTING_KEYS.has(key)) {
          await this.deps.settings.set(key, next[key] as JsonValue)
        }
      }
    }

    // Clear explicit opt-out marker ONLY when user actively re-enables and both writes succeed
    if (patch.enablePublicEgressLookup === true) {
      const cleared = await this.writeEgressOptOutMarker(false)
      if (!cleared) {
        this.egressOptOutMarker = true
        this.settings = { ...next, enablePublicEgressLookup: false }
        throw new Error('egress_opt_out_clear_failed')
      }
      this.egressOptOutMarker = false
      this.egressOptOutReadFailed = false
      this.settingsReadFailed = false
    } else if (patch.enablePublicEgressLookup === false) {
      this.settingsReadFailed = false
    }

    this.settings = {
      ...next,
      enablePublicEgressLookup:
        !this.settingsReadFailed &&
        !this.egressOptOutReadFailed &&
        !this.egressOptOutMarker &&
        next.enablePublicEgressLookup
    }
    let shouldPersist = prev.autoRefreshIntervalMinutes !== next.autoRefreshIntervalMinutes

    const prevRemoteSet = new Set(prev.enabledRemoteProbeMachineIds)
    const nextRemoteSet = new Set(next.enabledRemoteProbeMachineIds)
    const remoteChanged =
      prevRemoteSet.size !== nextRemoteSet.size ||
      [...prevRemoteSet].some((id) => !nextRemoteSet.has(id))

    if (remoteChanged) {
      shouldPersist = true
      for (const oldId of prevRemoteSet) {
        if (!nextRemoteSet.has(oldId)) {
          this.abortRemoteMachineRuns(oldId)
          delete this.probesByMachine[oldId]
          delete this.remoteNetworksByMachine[oldId]
          delete this.remoteIdentityByMachine[oldId]
          delete this.remoteErrorsByMachine[oldId]
          delete this.egressByMachine[oldId]
          delete this.syntheticCleanupWarningsByMachine[oldId]
          // Intentionally keep any unconfirmed pendingRemoteTerminals so warnings & cleanup persist
        }
      }
      await this.refreshHostCatalog()
    } else if (prev.enableTailscaleStatus !== next.enableTailscaleStatus) {
      await this.refreshHostCatalog()
    }

    if (shouldPersist) {
      await this.persistCache()
    }

    const state = this.buildStatePayload()
    this.deps.onStateChanged?.(state)
    return state
  }

  private async runRemoteMachineProbe(
    machine: MachineInfo,
    targetIds: readonly ServiceTargetId[],
    batchId: string | null,
    outerSignal?: AbortSignal,
    isBatchTimeout?: () => boolean
  ): Promise<{
    results: ServiceProbeResult[]
    error: RemoteProbeErrorRecord | null
    hasCleanupWarning: boolean
  }> {
    if (!this.isRemoteMachineEnabled(machine.id)) {
      return { results: [], error: null, hasCleanupWarning: false }
    }
    if (outerSignal?.aborted) {
      if (isBatchTimeout?.()) {
        const errRec: RemoteProbeErrorRecord = {
          machineId: machine.id,
          code: 'timeout',
          checkedAt: this.now(),
          detail: 'batch_time_budget_exceeded'
        }
        this.remoteErrorsByMachine[machine.id] = errRec
        return { results: [], error: errRec, hasCleanupWarning: false }
      }
      return { results: [], error: null, hasCleanupWarning: false }
    }

    // Retry cleanup of any previously unconfirmed self-created terminal on this host before probing again
    await this.reconcilePendingForMachine(machine.id, outerSignal)
    if (!this.isRemoteMachineEnabled(machine.id) || outerSignal?.aborted) {
      if (outerSignal?.aborted && isBatchTimeout?.()) {
        const errRec: RemoteProbeErrorRecord = {
          machineId: machine.id,
          code: 'timeout',
          checkedAt: this.now(),
          detail: 'batch_time_budget_exceeded'
        }
        this.remoteErrorsByMachine[machine.id] = errRec
        return { results: [], error: errRec, hasCleanupWarning: false }
      }
      return { results: [], error: null, hasCleanupWarning: false }
    }

    const effectiveBatchId = batchId ?? `remote-${this.now()}-${++this.batchCounter}`
    const includeEgress = this.isEgressAllowed()
    const runController = new AbortController()
    const onOuterAbort = (): void => runController.abort()
    outerSignal?.addEventListener('abort', onOuterAbort, { once: true })

    let machineControllers = this.activeRemoteControllers.get(machine.id)
    if (!machineControllers) {
      machineControllers = new Set<AbortController>()
      this.activeRemoteControllers.set(machine.id, machineControllers)
    }
    machineControllers.add(runController)
    if (includeEgress) {
      this.activeRemoteEgressControllers.add(runController)
    }

    // Clear only synthetic warnings; unconfirmed pendingRemoteTerminals warnings stay until confirmed closed
    delete this.syntheticCleanupWarningsByMachine[machine.id]

    let trackedTitle: string | null = null
    const runPromise = this.remoteAdapter.runProbe({
      machine,
      targetIds,
      samples: this.settings.probeSampleCount,
      timeoutMs: this.settings.probeTimeoutMs,
      batchId: effectiveBatchId,
      includeEgress,
      signal: runController.signal,
      isShuttingDown: () => this.shuttingDown,
      onTerminalCreateAttempt: async (rec) => {
        trackedTitle = rec.terminalTitle
        this.activeProbeTitles.add(rec.terminalTitle)
        this.pendingRemoteTerminals.set(rec.terminalTitle, { ...rec, unconfirmed: false })
        await this.persistCache()
      },
      onTerminalHandleKnown: async (title, handle) => {
        const existing = this.pendingRemoteTerminals.get(title)
        if (existing) {
          existing.terminalHandle = handle
          await this.persistCache()
        }
      },
      onTerminalConfirmedClosed: async (title) => {
        this.activeProbeTitles.delete(title)
        if (this.pendingRemoteTerminals.delete(title)) {
          await this.persistCache()
        }
      },
      onTerminalUnconfirmed: async (title, detail) => {
        this.activeProbeTitles.delete(title)
        const existing = this.pendingRemoteTerminals.get(title)
        if (existing) {
          existing.unconfirmed = true
          existing.warningDetail = detail
          await this.persistCache()
        }
      }
    })
    this.activeRemoteRuns.add(runPromise)

    let outcome
    try {
      outcome = await runPromise
    } finally {
      if (trackedTitle) {
        this.activeProbeTitles.delete(trackedTitle)
      }
      this.activeRemoteRuns.delete(runPromise)
      outerSignal?.removeEventListener('abort', onOuterAbort)
      machineControllers.delete(runController)
      if (machineControllers.size === 0) {
        this.activeRemoteControllers.delete(machine.id)
      }
      this.activeRemoteEgressControllers.delete(runController)
    }

    let hasCleanupWarning = false
    if (outcome.cleanupWarning) {
      hasCleanupWarning = true
      const tracked = this.pendingRemoteTerminals.get(outcome.cleanupWarning.terminalTitle)
      if (tracked) {
        tracked.unconfirmed = true
        tracked.warningDetail = outcome.cleanupWarning.detail
        await this.persistCache()
      } else {
        this.syntheticCleanupWarningsByMachine[machine.id] = {
          machineId: machine.id,
          terminalTitle: outcome.cleanupWarning.terminalTitle,
          checkedAt: this.now(),
          detail: outcome.cleanupWarning.detail
        }
      }
    }

    // Re-check opt-in before persisting or storing ANY data from this remote host
    if (!this.isRemoteMachineEnabled(machine.id)) {
      return { results: [], error: null, hasCleanupWarning }
    }

    if (!outcome.ok) {
      if (outcome.code === 'cancelled') {
        if (isBatchTimeout?.()) {
          const errRec: RemoteProbeErrorRecord = {
            machineId: machine.id,
            code: 'timeout',
            checkedAt: this.now(),
            detail: 'batch_time_budget_exceeded'
          }
          this.remoteErrorsByMachine[machine.id] = errRec
          return { results: [], error: errRec, hasCleanupWarning }
        }
        return { results: [], error: null, hasCleanupWarning }
      }
      const errRec: RemoteProbeErrorRecord = {
        machineId: machine.id,
        code: outcome.code,
        checkedAt: this.now(),
        detail: outcome.detail
      }
      this.remoteErrorsByMachine[machine.id] = errRec
      return { results: [], error: errRec, hasCleanupWarning }
    }

    // Stamp with local receipt time so remote clock skew cannot affect staleness or 30m TTL
    const receivedAt = this.now()
    delete this.remoteErrorsByMachine[machine.id]
    this.remoteIdentityByMachine[machine.id] = {
      ...outcome.hostIdentity,
      verifiedAt: receivedAt
    }
    this.remoteNetworksByMachine[machine.id] = {
      ...outcome.remoteNetwork,
      checkedAt: receivedAt
    }
    if (this.isEgressAllowed() && outcome.egress) {
      this.egressByMachine[machine.id] = {
        ...outcome.egress,
        checkedAt: receivedAt
      }
    }

    const existing = { ...this.probesByMachine[machine.id] }
    const stampedResults: ServiceProbeResult[] = []
    for (const res of outcome.results) {
      const stamped: ServiceProbeResult = {
        ...res,
        checkedAt: receivedAt,
        batchId: effectiveBatchId
      }
      existing[res.targetId] = stamped
      stampedResults.push(stamped)
    }
    this.probesByMachine[machine.id] = existing
    return { results: stampedResults, error: null, hasCleanupWarning }
  }

  private async refreshLocalEgressBestEffort(signal?: AbortSignal): Promise<void> {
    if (!this.isEgressAllowed() || signal?.aborted) {
      return
    }
    try {
      const runner = this.deps.egressRunner ?? lookupPublicEgress
      const result = await this.scheduler.runEgress(
        (runSignal) =>
          runner({
            machineId: 'local',
            timeoutMs: this.settings.probeTimeoutMs,
            signal: runSignal
          }),
        signal
      )
      if (this.isEgressAllowed() && result.errorCode !== 'cancelled') {
        this.egressByMachine.local = result
      }
    } catch {
      // Egress rate-limit or conflict must never disrupt HTTPS service probes
    }
  }

  async probeServices(
    machineId: string,
    targetIds?: ServiceTargetId[],
    signal?: AbortSignal
  ): Promise<ProbeServicesOutput> {
    await this.ensureInitialized()

    const requestedIds: ServiceTargetId[] =
      targetIds && targetIds.length > 0
        ? targetIds.filter((id): id is ServiceTargetId => isServiceTargetId(id))
        : FIXED_SERVICE_TARGETS.map((t) => t.id)

    if (requestedIds.length === 0) {
      return { state: this.buildStatePayload(), results: [] }
    }

    const isFullServiceSet = requestedIds.length === FIXED_SERVICE_TARGETS.length
    const isAllBatch = machineId === 'all'
    const isLocalOnly = machineId === 'local'

    let remoteTargetsToRun: MachineInfo[] = []
    if (isAllBatch) {
      const enabledSet = new Set(this.settings.enabledRemoteProbeMachineIds)
      remoteTargetsToRun = this.machines.filter(
        (m) =>
          m.kind === 'paired-runtime' &&
          m.connected !== false &&
          normalizePlatformName(m.platform) !== 'win32' &&
          enabledSet.has(m.id)
      )
    } else if (!isLocalOnly) {
      const targetMachine = this.machines.find((m) => m.id === machineId)
      if (!targetMachine || targetMachine.kind !== 'paired-runtime') {
        throw new RemoteProbeUnavailableError(machineId)
      }
      if (normalizePlatformName(targetMachine.platform) === 'win32') {
        throw new RemoteProbeUnavailableError(
          machineId,
          'is running Windows, which is not supported for paired remote probing yet'
        )
      }
      if (!this.settings.enabledRemoteProbeMachineIds.includes(machineId)) {
        throw new RemoteProbeUnavailableError(
          machineId,
          'is not opted in for remote probing (enable per machine first)'
        )
      }
      if (targetMachine.connected === false) {
        throw new RemoteProbeUnavailableError(machineId, 'is not connected')
      }
      remoteTargetsToRun = [targetMachine]
    }

    this.batchCounter += 1
    const batchId =
      isFullServiceSet && (isAllBatch || isLocalOnly)
        ? `batch-${this.now()}-${this.batchCounter}`
        : this.lastBatchId

    const schedulerKeys =
      isLocalOnly || isAllBatch
        ? [...requestedIds, ...remoteTargetsToRun.map((m) => `remote:${m.id}`)]
        : remoteTargetsToRun.map((m) => `remote:${m.id}`)
    const isScheduledBatch = isFullServiceSet && (isAllBatch || isLocalOnly)

    let batchOutcome: {
      localResults: ServiceProbeResult[]
      remoteResults: ServiceProbeResult[]
      remoteErrors: RemoteProbeErrorRecord[]
      anyCleanupWarning: boolean
      aborted: boolean
    }

    try {
      batchOutcome = await this.scheduler.runBatchOperation(
        { keys: schedulerKeys, isBatch: isScheduledBatch },
        async (runSignal) => {
          // Bound full Retest all wall-clock time within the panel's 115 s IPC cap
          const batchController = new AbortController()
          let batchTimedOut = false
          const onRunAbort = (): void => batchController.abort()
          runSignal.addEventListener('abort', onRunAbort, { once: true })
          const batchTimer =
            isAllBatch && remoteTargetsToRun.length > 0
              ? setTimeout(() => {
                  batchTimedOut = true
                  batchController.abort()
                }, this.maxAllBatchDurationMs)
              : null

          try {
            let localResults: ServiceProbeResult[] = []
            const remoteResults: ServiceProbeResult[] = []
            const remoteErrors: RemoteProbeErrorRecord[] = []
            let anyCleanupWarning = false

            const tasks: Array<Promise<void>> = []

            if (isLocalOnly || isAllBatch) {
              const targets = requestedIds.map((id) => FIXED_SERVICE_MAP[id])
              const runner = this.deps.probeRunner ?? probeHttpsService
              tasks.push(
                runWithConcurrency(targets, LOCAL_TARGET_CONCURRENCY, (target) =>
                  runner('local', target, {
                    samples: this.settings.probeSampleCount,
                    timeoutMs: this.settings.probeTimeoutMs,
                    batchId,
                    signal: batchController.signal
                  })
                ).then((res) => {
                  localResults = res
                })
              )

              if (isFullServiceSet && this.isEgressAllowed()) {
                tasks.push(this.refreshLocalEgressBestEffort(batchController.signal))
              }
            }

            if (remoteTargetsToRun.length > 0) {
              tasks.push(
                runWithConcurrency(remoteTargetsToRun, REMOTE_HOST_CONCURRENCY, (remoteMachine) =>
                  this.runRemoteMachineProbe(
                    remoteMachine,
                    requestedIds,
                    batchId,
                    batchController.signal,
                    () => batchTimedOut && !runSignal.aborted
                  )
                ).then((outcomes) => {
                  for (const item of outcomes) {
                    remoteResults.push(...item.results)
                    if (item.error) {
                      remoteErrors.push(item.error)
                    }
                    if (item.hasCleanupWarning) {
                      anyCleanupWarning = true
                    }
                  }
                })
              )
            }

            await Promise.all(tasks)

            return {
              localResults,
              remoteResults,
              remoteErrors,
              anyCleanupWarning,
              aborted: runSignal.aborted
            }
          } finally {
            if (batchTimer) {
              clearTimeout(batchTimer)
            }
            runSignal.removeEventListener('abort', onRunAbort)
          }
        },
        signal
      )
    } catch (error) {
      if (error instanceof RateLimitError) {
        return {
          state: this.buildStatePayload(),
          results: [],
          rateLimitedRetryAfterMs: error.retryAfterMs
        }
      }
      if (error instanceof BusyConflictError) {
        return {
          state: this.buildStatePayload(),
          results: [],
          conflict: true
        }
      }
      throw error
    }

    const allResults: ServiceProbeResult[] = []

    if (isLocalOnly || isAllBatch) {
      const localAllCancelled =
        batchOutcome.aborted ||
        (batchOutcome.localResults.length > 0 &&
          batchOutcome.localResults.every(
            (r) => r.status === 'unreachable' && r.errorCategory === 'cancelled'
          ))
      if (
        localAllCancelled &&
        batchOutcome.remoteResults.length === 0 &&
        batchOutcome.remoteErrors.length === 0
      ) {
        const state = this.buildStatePayload()
        if (batchOutcome.anyCleanupWarning) {
          this.deps.onStateChanged?.(state)
        }
        return { state, results: [], cancelled: true }
      }

      const existingLocal = { ...this.probesByMachine.local }
      for (const res of batchOutcome.localResults) {
        if (res.status === 'unreachable' && res.errorCategory === 'cancelled') {
          continue
        }
        existingLocal[res.targetId] = { ...res, batchId: res.batchId ?? batchId }
        allResults.push(existingLocal[res.targetId]!)
      }
      this.probesByMachine.local = existingLocal
    }

    allResults.push(...batchOutcome.remoteResults)

    if (batchOutcome.aborted && allResults.length === 0 && batchOutcome.remoteErrors.length === 0) {
      const state = this.buildStatePayload()
      if (batchOutcome.anyCleanupWarning) {
        this.deps.onStateChanged?.(state)
      }
      return { state, results: [], cancelled: true }
    }

    if (isScheduledBatch && allResults.length > 0) {
      this.lastBatchId = batchId
      this.lastBatchCheckedAt = this.now()
    }

    await this.persistCache()
    const state = this.buildStatePayload()
    this.deps.onStateChanged?.(state)
    return {
      state,
      results: allResults,
      ...(batchOutcome.remoteErrors.length > 0 ? { remoteErrors: batchOutcome.remoteErrors } : {})
    }
  }

  async lookupEgress(machineId: string, signal?: AbortSignal): Promise<LookupEgressOutput> {
    await this.ensureInitialized()

    if (machineId !== 'local') {
      const result: EgressLookupResult = {
        machineId,
        providerId: PRIMARY_EGRESS_PROVIDER.id,
        providerName: PRIMARY_EGRESS_PROVIDER.name,
        providerEndpoint: PRIMARY_EGRESS_PROVIDER.endpoint,
        checkedAt: this.now(),
        ip: null,
        region: null,
        isp: null,
        errorCode: 'remote_unavailable',
        errorDetail: 'remote_probe_unsupported'
      }
      return { state: this.buildStatePayload(), result }
    }

    if (!this.isEgressAllowed()) {
      const result: EgressLookupResult = {
        machineId: 'local',
        providerId: PRIMARY_EGRESS_PROVIDER.id,
        providerName: PRIMARY_EGRESS_PROVIDER.name,
        providerEndpoint: PRIMARY_EGRESS_PROVIDER.endpoint,
        checkedAt: this.now(),
        ip: null,
        region: null,
        isp: null,
        errorCode: 'disabled',
        errorDetail:
          this.settingsReadFailed || this.egressOptOutReadFailed
            ? 'settings_unreadable'
            : 'egress_lookup_disabled'
      }
      return { state: this.buildStatePayload(), result }
    }

    const runner = this.deps.egressRunner ?? lookupPublicEgress
    let result: EgressLookupResult
    try {
      result = await this.scheduler.runEgress(
        (runSignal) =>
          runner({
            machineId: 'local',
            timeoutMs: this.settings.probeTimeoutMs,
            signal: runSignal
          }),
        signal
      )
    } catch (error) {
      if (error instanceof RateLimitError) {
        return {
          state: this.buildStatePayload(),
          result: {
            machineId: 'local',
            providerId: PRIMARY_EGRESS_PROVIDER.id,
            providerName: PRIMARY_EGRESS_PROVIDER.name,
            providerEndpoint: PRIMARY_EGRESS_PROVIDER.endpoint,
            checkedAt: this.now(),
            ip: null,
            region: null,
            isp: null,
            errorCode: 'rate_limited',
            errorDetail: String(error.retryAfterMs)
          },
          rateLimitedRetryAfterMs: error.retryAfterMs
        }
      }
      if (error instanceof BusyConflictError) {
        return {
          state: this.buildStatePayload(),
          result: {
            machineId: 'local',
            providerId: PRIMARY_EGRESS_PROVIDER.id,
            providerName: PRIMARY_EGRESS_PROVIDER.name,
            providerEndpoint: PRIMARY_EGRESS_PROVIDER.endpoint,
            checkedAt: this.now(),
            ip: null,
            region: null,
            isp: null,
            errorCode: 'other',
            errorDetail: 'conflict'
          },
          conflict: true
        }
      }
      throw error
    }

    // Memory-only per-machine cache: never persisted to disk, and never saved if disabled mid-flight
    if (this.isEgressAllowed() && result.errorCode !== 'cancelled') {
      this.egressByMachine.local = result
    }

    const state = this.buildStatePayload()
    this.deps.onStateChanged?.(state)
    return { state, result }
  }

  cancelAll(): void {
    this.scheduler.cancelAll()
    for (const controllers of this.activeRemoteControllers.values()) {
      for (const controller of controllers) {
        controller.abort()
      }
    }
    this.abortRemoteEgressRuns()
  }

  /**
   * Cancels active runs and waits for in-flight remote terminal cleanup within the host's
   * deactivation budget (2 s in Orca), persisting any unconfirmed self-created terminal records
   * for non-blocking background reconciliation on next startup.
   */
  async shutdown(budgetMs = 1750): Promise<void> {
    this.shuttingDown = true
    this.cancelAll()
    const inFlight = [...this.activeRemoteRuns]
    if (inFlight.length > 0) {
      const waitMs = Math.max(50, budgetMs - 250)
      await Promise.race([
        Promise.allSettled(inFlight),
        new Promise<void>((resolve) => setTimeout(resolve, waitMs))
      ])
    }
    for (const rec of this.pendingRemoteTerminals.values()) {
      if (!rec.unconfirmed) {
        rec.unconfirmed = true
        rec.warningDetail = rec.warningDetail ?? 'shutdown_incomplete'
      }
    }
    await this.persistCache()
  }
}
