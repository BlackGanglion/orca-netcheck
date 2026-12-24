import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import type { ServiceTargetId } from '../shared/services.ts'
import type {
  EgressLookupResult,
  LocalNetworkSnapshot,
  MachineInfo,
  RemoteHostIdentity,
  RemoteProbeErrorCode,
  ServiceProbeResult
} from '../shared/types'
import { resolveOrcaCliCommand } from './host-adapter.ts'
import {
  buildRemoteProbePayloadScript,
  buildRemoteShellCommand,
  hasCompleteRemoteProbeFrame,
  normalizePlatformName,
  parseRemoteProbeOutput
} from './remote-probe-script.ts'

const RUNTIME_ID_PATTERN = /^runtime:([A-Za-z0-9._-]+)$/
export const NETCHECK_PROBE_TITLE_PATTERN = /^NetCheck Probe [0-9a-f]{24}$/
const MAX_RAW_CHARS = 128 * 1024
const POLL_INTERVAL_MS = 350
const DEFAULT_UNCERTAIN_CREATE_SWEEP_DELAYS_MS = [0, 1000, 2000] as const

export type OrcaCliExecResult = {
  ok: boolean
  code?: string
  stdout: string
  stderr: string
  timedOut?: boolean
  aborted?: boolean
}

export type OrcaCliExecutor = (
  command: string,
  args: readonly string[],
  options: { timeoutMs: number; signal?: AbortSignal }
) => Promise<OrcaCliExecResult>

export type PendingRemoteTerminalRecord = {
  machineId: string
  envId: string
  worktreeSelector: string
  terminalTitle: string
  terminalHandle: string | null
  createdAt: number
  unconfirmed?: boolean
  warningDetail?: string
}

export type RemoteProbeRequest = {
  machine: MachineInfo
  targetIds: readonly ServiceTargetId[]
  samples: number
  timeoutMs: number
  batchId: string
  includeEgress?: boolean
  signal?: AbortSignal
  isShuttingDown?: () => boolean
  onTerminalCreateAttempt?: (record: PendingRemoteTerminalRecord) => Promise<void> | void
  onTerminalHandleKnown?: (terminalTitle: string, terminalHandle: string) => Promise<void> | void
  onTerminalConfirmedClosed?: (terminalTitle: string) => Promise<void> | void
  onTerminalUnconfirmed?: (terminalTitle: string, detail: string) => Promise<void> | void
}

export type RemoteProbeCleanupWarning = {
  terminalTitle: string
  detail: string
}

export type RemoteProbeRunOutcome =
  | {
      ok: true
      hostIdentity: RemoteHostIdentity
      remoteNetwork: LocalNetworkSnapshot
      results: ServiceProbeResult[]
      egress: EgressLookupResult | null
      cleanupWarning?: RemoteProbeCleanupWarning | null
    }
  | {
      ok: false
      code: RemoteProbeErrorCode
      detail: string
      cleanupWarning?: RemoteProbeCleanupWarning | null
    }

export type PendingTerminalReconcileResult = {
  confirmedClosed: boolean
  warning: RemoteProbeCleanupWarning | null
  discoveredHandle?: string | null
}

export type RemoteProbeAdapter = {
  runProbe(request: RemoteProbeRequest): Promise<RemoteProbeRunOutcome>
  reconcilePendingTerminal?(
    record: PendingRemoteTerminalRecord,
    options?: { timeoutMs?: number }
  ): Promise<PendingTerminalReconcileResult>
}

export function extractPairedEnvironmentId(machineId: string): string | null {
  const match = RUNTIME_ID_PATTERN.exec(machineId)
  return match ? match[1]! : null
}

function defaultExecOrcaCli(
  command: string,
  args: readonly string[],
  options: { timeoutMs: number; signal?: AbortSignal }
): Promise<OrcaCliExecResult> {
  return new Promise((resolve) => {
    if (options.signal?.aborted) {
      resolve({ ok: false, code: 'ABORT_ERR', stdout: '', stderr: '', aborted: true })
      return
    }
    const child = execFile(
      command,
      [...args],
      {
        timeout: options.timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        signal: options.signal
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ ok: true, stdout, stderr })
          return
        }
        const err = error as NodeJS.ErrnoException & { killed?: boolean }
        const aborted = Boolean(
          options.signal?.aborted || err.code === 'ABORT_ERR' || err.name === 'AbortError'
        )
        const timedOut = Boolean(!aborted && err.killed)
        resolve({
          ok: false,
          code: typeof err.code === 'string' ? err.code : undefined,
          stdout: stdout ?? '',
          stderr: stderr ?? '',
          timedOut,
          aborted
        })
      }
    )
    child.on('error', () => {
      // Handled by execFile callback
    })
  })
}

function parseJsonSafe(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function extractCliErrorMeta(
  res: OrcaCliExecResult,
  parsed: Record<string, unknown> | null
): { errCode: string; errMsg: string } {
  const errObj =
    parsed?.error && typeof parsed.error === 'object'
      ? (parsed.error as Record<string, unknown>)
      : null
  const errCode = typeof errObj?.code === 'string' ? errObj.code.toLowerCase() : ''
  const errMsg =
    typeof errObj?.message === 'string'
      ? errObj.message.toLowerCase()
      : `${res.stderr} ${res.stdout}`.toLowerCase()
  return { errCode, errMsg }
}

function classifyCliError(
  res: OrcaCliExecResult,
  parsed: Record<string, unknown> | null
): { code: RemoteProbeErrorCode; detail: string } {
  if (res.aborted) {
    return { code: 'cancelled', detail: 'aborted' }
  }
  if (res.timedOut) {
    return { code: 'timeout', detail: 'cli_timeout' }
  }
  if (res.code === 'ENOENT') {
    return { code: 'cli_unavailable', detail: 'orca_cli_not_found' }
  }

  const { errCode, errMsg } = extractCliErrorMeta(res, parsed)

  if (
    errCode.includes('permission') ||
    errCode.includes('not_permitted') ||
    errCode.includes('denied') ||
    errCode.includes('unauthorized') ||
    errMsg.includes('permission denied') ||
    errMsg.includes('not permitted') ||
    errMsg.includes('unauthorized')
  ) {
    return { code: 'permission_denied', detail: errCode || 'permission_denied' }
  }

  if (
    errCode.includes('unreachable') ||
    errCode.includes('offline') ||
    errCode.includes('disconnected') ||
    errCode.includes('connection') ||
    errMsg.includes('not connected') ||
    errMsg.includes('offline') ||
    errMsg.includes('unreachable') ||
    errMsg.includes('econnrefused') ||
    errMsg.includes('failed to connect')
  ) {
    return { code: 'disconnected', detail: errCode || 'disconnected' }
  }

  if (errMsg.includes('worktree') && (errMsg.includes('no ') || errMsg.includes('not found'))) {
    return { code: 'no_worktree', detail: errCode || 'no_worktree' }
  }

  if (errCode.includes('timeout') || errMsg.includes('timed out')) {
    return { code: 'timeout', detail: errCode || 'timeout' }
  }

  return { code: 'failed', detail: errCode || 'cli_failed' }
}

function isAlreadyClosedTerminalError(
  res: OrcaCliExecResult,
  parsed: Record<string, unknown> | null
): boolean {
  const { errCode, errMsg } = extractCliErrorMeta(res, parsed)
  if (
    errCode.includes('environment') ||
    errCode.includes('worktree') ||
    errCode.includes('workspace') ||
    errCode.includes('repo') ||
    errCode.includes('host') ||
    errCode.includes('method') ||
    errMsg.includes('environment not found') ||
    errMsg.includes('unknown environment') ||
    errMsg.includes('worktree not found') ||
    errMsg.includes('workspace not found') ||
    errMsg.includes('host not found') ||
    errMsg.includes('method not found')
  ) {
    return false
  }
  return (
    errCode === 'terminal_not_found' ||
    errCode === 'tab_not_found' ||
    errCode === 'pane_not_found' ||
    errCode === 'terminal_pane_closed' ||
    errCode === 'terminal_already_closed' ||
    errCode === 'pty_not_found' ||
    errMsg.includes('terminal not found') ||
    errMsg.includes('no such terminal') ||
    errMsg.includes('terminal already closed') ||
    errMsg.includes('terminal is already closed') ||
    errMsg.includes('tab not found') ||
    errMsg.includes('pane not found') ||
    errMsg.includes('pty not found')
  )
}

/**
 * Selects only a non-archived worktree owned locally by the paired host (`hostId === 'local'`),
 * rejecting `ssh:` / `runtime:` / unverified worktrees so probes never second-hop to another box.
 */
function pickEligibleWorktreeSelector(parsed: Record<string, unknown> | null): {
  selector: string | null
  rejectedNonLocalCount: number
} {
  const result =
    parsed?.result && typeof parsed.result === 'object'
      ? (parsed.result as Record<string, unknown>)
      : null
  const list = Array.isArray(result?.worktrees) ? result.worktrees : []
  let rejectedNonLocalCount = 0

  for (const item of list) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const wt = item as Record<string, unknown>
    if (wt.isArchived === true) {
      continue
    }
    if (wt.hostId !== 'local') {
      rejectedNonLocalCount += 1
      continue
    }
    const identity =
      wt.identity && typeof wt.identity === 'object'
        ? (wt.identity as Record<string, unknown>)
        : null
    if (
      identity &&
      typeof identity.executionHostId === 'string' &&
      identity.executionHostId !== 'local'
    ) {
      rejectedNonLocalCount += 1
      continue
    }
    if (typeof wt.connectionId === 'string' && wt.connectionId.trim().length > 0) {
      rejectedNonLocalCount += 1
      continue
    }
    if (typeof wt.id === 'string' && wt.id.trim().length > 0) {
      return { selector: `id:${wt.id.trim()}`, rejectedNonLocalCount }
    }
    if (typeof wt.path === 'string' && wt.path.trim().length > 0) {
      return { selector: `path:${wt.path.trim()}`, rejectedNonLocalCount }
    }
  }
  return { selector: null, rejectedNonLocalCount }
}

function collectPaneHandles(node: unknown, out: Set<string>): void {
  if (!node || typeof node !== 'object') {
    return
  }
  const obj = node as Record<string, unknown>
  if (obj.type === 'terminal') {
    if (typeof obj.handle === 'string' && obj.handle.trim().length > 0) {
      out.add(obj.handle.trim())
    }
    return
  }
  if (obj.type === 'pane-split') {
    collectPaneHandles(obj.first, out)
    collectPaneHandles(obj.second, out)
  }
}

function walkVisualLayoutNode(
  node: unknown,
  targetTitle: string,
  handles: Set<string>,
  tabIds: Set<string>
): void {
  if (!node || typeof node !== 'object') {
    return
  }
  const obj = node as Record<string, unknown>
  if (obj.type === 'split') {
    walkVisualLayoutNode(obj.first, targetTitle, handles, tabIds)
    walkVisualLayoutNode(obj.second, targetTitle, handles, tabIds)
    return
  }
  if (obj.type === 'group' && Array.isArray(obj.tabs)) {
    for (const rawTab of obj.tabs) {
      if (!rawTab || typeof rawTab !== 'object') {
        continue
      }
      const tab = rawTab as Record<string, unknown>
      const title = typeof tab.title === 'string' ? tab.title.trim() : ''
      if (title === targetTitle) {
        if (typeof tab.tabId === 'string' && tab.tabId.trim().length > 0) {
          tabIds.add(tab.tabId.trim())
        }
        collectPaneHandles(tab.panes, handles)
      }
    }
  }
}

/** Finds terminal handles matching a unique probe tab title across visualLayouts and flat rows. */
export function findTerminalHandlesByTitle(
  listJson: Record<string, unknown> | null,
  targetTitle: string
): string[] {
  if (!NETCHECK_PROBE_TITLE_PATTERN.test(targetTitle)) {
    return []
  }
  const result =
    listJson?.result && typeof listJson.result === 'object'
      ? (listJson.result as Record<string, unknown>)
      : null
  if (!result) {
    return []
  }

  const handles = new Set<string>()
  const matchedTabIds = new Set<string>()

  if (Array.isArray(result.visualLayouts)) {
    for (const rawLayout of result.visualLayouts) {
      if (rawLayout && typeof rawLayout === 'object') {
        const layout = rawLayout as Record<string, unknown>
        walkVisualLayoutNode(layout.root, targetTitle, handles, matchedTabIds)
      }
    }
  }

  if (Array.isArray(result.terminals)) {
    for (const rawTerm of result.terminals) {
      if (!rawTerm || typeof rawTerm !== 'object') {
        continue
      }
      const term = rawTerm as Record<string, unknown>
      const handle = typeof term.handle === 'string' ? term.handle.trim() : ''
      if (!handle) {
        continue
      }
      const tabId = typeof term.tabId === 'string' ? term.tabId.trim() : ''
      const title = typeof term.title === 'string' ? term.title.trim() : ''
      const paneTitle = typeof term.paneTitle === 'string' ? term.paneTitle.trim() : ''
      if (
        (tabId && matchedTabIds.has(tabId)) ||
        title === targetTitle ||
        paneTitle === targetTitle
      ) {
        handles.add(handle)
      }
    }
  }

  return [...handles]
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Decoupled Orca `--environment` remote probe adapter.
 * Selects only a local (`hostId === 'local'`) worktree on the paired host (refusing SSH second-hops),
 * rejects Windows paired hosts, creates one dedicated temporary terminal titled with the run's nonce,
 * validates nonce/batchId/platform/target completeness with local receipt timestamps, closes the
 * terminal in `finally` (always warning whenever closure cannot be confirmed, including late creates),
 * and supports startup reconciliation of unconfirmed self-created probe terminals.
 */
export function createOrcaRemoteProbeAdapter(options?: {
  orcaCliCommand?: string
  executor?: OrcaCliExecutor
  generateNonce?: () => string
  pollIntervalMs?: number
  uncertainCreateSweepDelaysMs?: readonly number[]
  now?: () => number
}): RemoteProbeAdapter {
  const orcaBin = options?.orcaCliCommand ?? resolveOrcaCliCommand()
  const exec = options?.executor ?? defaultExecOrcaCli
  const genNonce = options?.generateNonce ?? (() => randomBytes(12).toString('hex'))
  const pollIntervalMs = options?.pollIntervalMs ?? POLL_INTERVAL_MS
  const sweepDelays =
    options?.uncertainCreateSweepDelaysMs ?? DEFAULT_UNCERTAIN_CREATE_SWEEP_DELAYS_MS
  const now = options?.now ?? (() => Date.now())

  async function closeSingleHandle(
    envId: string,
    handle: string,
    timeoutMs = 6000
  ): Promise<{ ok: true } | { ok: false; detail: string }> {
    try {
      const closeRes = await exec(
        orcaBin,
        ['terminal', 'close', '--environment', envId, '--terminal', handle, '--tab', '--json'],
        { timeoutMs }
      )
      const closeJson = parseJsonSafe(closeRes.stdout)
      if (
        (closeRes.ok && closeJson?.ok !== false) ||
        isAlreadyClosedTerminalError(closeRes, closeJson)
      ) {
        return { ok: true }
      }
      const { errCode } = extractCliErrorMeta(closeRes, closeJson)
      return {
        ok: false,
        detail: errCode || (closeRes.timedOut ? 'close_timeout' : 'close_failed')
      }
    } catch {
      return { ok: false, detail: 'close_exception' }
    }
  }

  async function sweepAndCloseUncertainCreate(
    envId: string,
    worktreeSelector: string,
    terminalTitle: string,
    allowDelayedRetry: boolean,
    isShuttingDown?: () => boolean
  ): Promise<{ confirmedClosed: boolean; warning: RemoteProbeCleanupWarning | null }> {
    const delays = allowDelayedRetry && !isShuttingDown?.() ? sweepDelays : [0]
    let listSucceededOnce = false
    let foundAny = false
    let lastCloseError: string | null = null

    for (const delay of delays) {
      if (delay > 0) {
        if (isShuttingDown?.()) {
          break
        }
        await sleep(delay)
      }
      const timeoutMs = isShuttingDown?.() ? 1200 : 5000
      try {
        const listRes = await exec(
          orcaBin,
          [
            'terminal',
            'list',
            '--environment',
            envId,
            '--worktree',
            worktreeSelector,
            '--include-visual-layouts',
            '--limit',
            '200',
            '--json'
          ],
          { timeoutMs }
        )
        const listJson = parseJsonSafe(listRes.stdout)
        if (!listRes.ok || listJson?.ok === false) {
          continue
        }
        listSucceededOnce = true
        const handles = findTerminalHandlesByTitle(listJson, terminalTitle)
        if (handles.length > 0) {
          foundAny = true
          for (const handle of handles) {
            const closeOut = await closeSingleHandle(
              envId,
              handle,
              isShuttingDown?.() ? 1200 : 6000
            )
            if (!closeOut.ok) {
              lastCloseError = closeOut.detail
            }
          }
          break
        }
      } catch {
        // Retry next sweep window
      }
    }

    if (lastCloseError) {
      return { confirmedClosed: false, warning: { terminalTitle, detail: lastCloseError } }
    }
    if (foundAny) {
      return { confirmedClosed: true, warning: null }
    }
    if (!listSucceededOnce) {
      return { confirmedClosed: false, warning: { terminalTitle, detail: 'cleanup_sweep_failed' } }
    }
    // Uncertain create with 0 matches cannot rule out late creation on the remote host: always warn
    return {
      confirmedClosed: false,
      warning: { terminalTitle, detail: 'uncertain_create_unconfirmed' }
    }
  }

  return {
    async reconcilePendingTerminal(
      record: PendingRemoteTerminalRecord,
      reconcileOpts?: { timeoutMs?: number }
    ): Promise<PendingTerminalReconcileResult> {
      // Strictly guard on exact nonce-bearing NetCheck title so user terminals are never touched
      if (!NETCHECK_PROBE_TITLE_PATTERN.test(record.terminalTitle)) {
        return { confirmedClosed: true, warning: null }
      }
      const cliTimeoutMs = reconcileOpts?.timeoutMs ?? 5000
      if (record.terminalHandle) {
        const closeOut = await closeSingleHandle(record.envId, record.terminalHandle, cliTimeoutMs)
        if (closeOut.ok) {
          return { confirmedClosed: true, warning: null }
        }
      }

      try {
        const listRes = await exec(
          orcaBin,
          [
            'terminal',
            'list',
            '--environment',
            record.envId,
            '--worktree',
            record.worktreeSelector,
            '--include-visual-layouts',
            '--limit',
            '200',
            '--json'
          ],
          { timeoutMs: cliTimeoutMs }
        )
        const listJson = parseJsonSafe(listRes.stdout)
        if (!listRes.ok || listJson?.ok === false) {
          return {
            confirmedClosed: false,
            warning: { terminalTitle: record.terminalTitle, detail: 'startup_cleanup_sweep_failed' }
          }
        }
        const handles = findTerminalHandlesByTitle(listJson, record.terminalTitle)
        if (handles.length > 0) {
          for (const handle of handles) {
            const closeOut = await closeSingleHandle(record.envId, handle, cliTimeoutMs)
            if (!closeOut.ok) {
              return {
                confirmedClosed: false,
                discoveredHandle: handle,
                warning: { terminalTitle: record.terminalTitle, detail: closeOut.detail }
              }
            }
          }
          return { confirmedClosed: true, warning: null }
        }
        if (record.terminalHandle) {
          // Handle existed earlier and is now absent from the worktree listing -> confirmed closed
          return { confirmedClosed: true, warning: null }
        }
        // Uncertain create with 0 matches remains unconfirmed so the warning persists across batches & restarts
        return {
          confirmedClosed: false,
          warning: {
            terminalTitle: record.terminalTitle,
            detail: 'uncertain_create_unconfirmed'
          }
        }
      } catch {
        return {
          confirmedClosed: false,
          warning: { terminalTitle: record.terminalTitle, detail: 'startup_cleanup_sweep_failed' }
        }
      }
    },

    async runProbe(request: RemoteProbeRequest): Promise<RemoteProbeRunOutcome> {
      const envId = extractPairedEnvironmentId(request.machine.id)
      if (!envId || request.machine.kind !== 'paired-runtime') {
        return { ok: false, code: 'unsupported_host', detail: 'not_paired_runtime' }
      }
      if (normalizePlatformName(request.machine.platform) === 'win32') {
        return { ok: false, code: 'unsupported_host', detail: 'windows_remote_unsupported' }
      }
      if (request.machine.connected === false) {
        return { ok: false, code: 'disconnected', detail: 'host_not_connected' }
      }
      if (request.signal?.aborted) {
        return { ok: false, code: 'cancelled', detail: 'aborted_before_start' }
      }

      const nonce = genNonce()
      const terminalTitle = `NetCheck Probe ${nonce}`
      const scriptSource = buildRemoteProbePayloadScript({
        nonce,
        batchId: request.batchId,
        targetIds: request.targetIds,
        samples: request.samples,
        timeoutMs: request.timeoutMs,
        includeEgress: request.includeEgress === true
      })
      const scriptB64 = Buffer.from(scriptSource, 'utf8').toString('base64')
      const shellCommand = buildRemoteShellCommand(
        request.machine.platform,
        scriptB64,
        nonce,
        request.batchId
      )

      const rounds = Math.ceil(request.targetIds.length / 2)
      const egressBudget = request.includeEgress ? 9000 : 0
      const totalBudgetMs = Math.min(
        95_000,
        Math.max(20_000, rounds * request.samples * request.timeoutMs + egressBudget + 15_000)
      )
      const deadline = now() + totalBudgetMs

      const wtRes = await exec(
        orcaBin,
        ['worktree', 'list', '--environment', envId, '--limit', '200', '--json'],
        {
          timeoutMs: Math.min(8000, Math.max(1500, deadline - now())),
          signal: request.signal
        }
      )
      const wtJson = parseJsonSafe(wtRes.stdout)
      if (!wtRes.ok || wtJson?.ok === false) {
        return { ok: false, ...classifyCliError(wtRes, wtJson) }
      }

      const { selector: worktreeSelector, rejectedNonLocalCount } =
        pickEligibleWorktreeSelector(wtJson)
      if (!worktreeSelector) {
        return {
          ok: false,
          code: 'no_worktree',
          detail:
            rejectedNonLocalCount > 0
              ? 'only_non_local_worktrees_ssh_hop_refused'
              : 'no_local_remote_worktree'
        }
      }

      let terminalHandle: string | null = null
      let createAttempted = false
      let definitivePreCreateRefusal = false
      let needsUncertainCreateSweep = false
      let allowDelayedSweepRetry = false
      let cleanupWarning: RemoteProbeCleanupWarning | null = null
      let outcome: RemoteProbeRunOutcome = { ok: false, code: 'failed', detail: 'unexpected' }

      try {
        const remainingBeforeCreate = deadline - now()
        if (request.signal?.aborted) {
          outcome = { ok: false, code: 'cancelled', detail: 'aborted' }
        } else if (remainingBeforeCreate <= 0) {
          outcome = { ok: false, code: 'timeout', detail: 'remote_probe_timeout' }
        } else {
          createAttempted = true
          await request.onTerminalCreateAttempt?.({
            machineId: request.machine.id,
            envId,
            worktreeSelector,
            terminalTitle,
            terminalHandle: null,
            createdAt: now()
          })

          const createRes = await exec(
            orcaBin,
            [
              'terminal',
              'create',
              '--environment',
              envId,
              '--worktree',
              worktreeSelector,
              '--title',
              terminalTitle,
              '--command',
              shellCommand,
              '--json'
            ],
            {
              timeoutMs: Math.min(12_000, Math.max(1500, remainingBeforeCreate)),
              signal: request.signal
            }
          )
          const createJson = parseJsonSafe(createRes.stdout)

          if (!createRes.ok || createJson?.ok === false) {
            const classified = classifyCliError(createRes, createJson)
            definitivePreCreateRefusal =
              !createRes.timedOut &&
              !createRes.aborted &&
              (createRes.code === 'ENOENT' ||
                classified.code === 'permission_denied' ||
                classified.code === 'disconnected' ||
                classified.code === 'no_worktree')
            if (!definitivePreCreateRefusal) {
              needsUncertainCreateSweep = true
              allowDelayedSweepRetry = Boolean(createRes.timedOut || createRes.aborted)
            }
            outcome = { ok: false, ...classified }
          } else {
            const resultObj =
              createJson?.result && typeof createJson.result === 'object'
                ? (createJson.result as Record<string, unknown>)
                : null
            const termObj =
              resultObj?.terminal && typeof resultObj.terminal === 'object'
                ? (resultObj.terminal as Record<string, unknown>)
                : null
            terminalHandle =
              typeof termObj?.handle === 'string' && termObj.handle.trim().length > 0
                ? termObj.handle.trim()
                : null

            if (!terminalHandle) {
              needsUncertainCreateSweep = true
              allowDelayedSweepRetry = true
              outcome = { ok: false, code: 'failed', detail: 'missing_terminal_handle' }
            } else {
              await request.onTerminalHandleKnown?.(terminalTitle, terminalHandle)

              if (
                typeof termObj?.executionHostId === 'string' &&
                termObj.executionHostId !== 'local'
              ) {
                outcome = { ok: false, code: 'invalid_output', detail: 'non_local_execution_host' }
              } else {
                const allLines: string[] = []
                let totalChars = 0
                let cursor = '0'
                let loopError: RemoteProbeRunOutcome | null = null

                // Read incrementally via cursor while the temporary terminal stays open; Orca clears
                // stream output once a PTY exits, so we wait for the nonce-framed end marker and then
                // close the tab unconditionally in finally.
                while (true) {
                  if (request.signal?.aborted) {
                    loopError = { ok: false, code: 'cancelled', detail: 'aborted' }
                    break
                  }
                  const remainingMs = deadline - now()
                  if (remainingMs <= 0) {
                    loopError = { ok: false, code: 'timeout', detail: 'remote_probe_timeout' }
                    break
                  }

                  const readRes = await exec(
                    orcaBin,
                    [
                      'terminal',
                      'read',
                      '--environment',
                      envId,
                      '--terminal',
                      terminalHandle,
                      '--cursor',
                      cursor,
                      '--limit',
                      '300',
                      '--json'
                    ],
                    {
                      timeoutMs: Math.min(8000, Math.max(1500, remainingMs)),
                      signal: request.signal
                    }
                  )
                  const readJson = parseJsonSafe(readRes.stdout)
                  if (!readRes.ok || readJson?.ok === false) {
                    loopError = { ok: false, ...classifyCliError(readRes, readJson) }
                    break
                  }

                  const readResult =
                    readJson?.result && typeof readJson.result === 'object'
                      ? (readJson.result as Record<string, unknown>)
                      : null
                  const readTerm =
                    readResult?.terminal && typeof readResult.terminal === 'object'
                      ? (readResult.terminal as Record<string, unknown>)
                      : null
                  if (
                    typeof readTerm?.executionHostId === 'string' &&
                    readTerm.executionHostId !== 'local'
                  ) {
                    loopError = {
                      ok: false,
                      code: 'invalid_output',
                      detail: 'non_local_execution_host'
                    }
                    break
                  }
                  const tail = Array.isArray(readTerm?.tail)
                    ? readTerm.tail.filter((line): line is string => typeof line === 'string')
                    : []

                  let overflow = false
                  for (const line of tail) {
                    totalChars += line.length
                    if (totalChars > MAX_RAW_CHARS) {
                      loopError = {
                        ok: false,
                        code: 'invalid_output',
                        detail: 'raw_output_limit_exceeded'
                      }
                      overflow = true
                      break
                    }
                    allLines.push(line)
                  }
                  if (overflow) {
                    break
                  }

                  const nextCursorRaw = readTerm?.nextCursor
                  if (
                    (typeof nextCursorRaw === 'string' && nextCursorRaw.length > 0) ||
                    typeof nextCursorRaw === 'number'
                  ) {
                    cursor = String(nextCursorRaw)
                  }

                  if (hasCompleteRemoteProbeFrame(allLines, nonce)) {
                    break
                  }

                  const status = typeof readTerm?.status === 'string' ? readTerm.status : ''
                  const limited = readTerm?.limited === true
                  if (status === 'exited' && !limited) {
                    break
                  }

                  if (!limited) {
                    const delay = Math.min(pollIntervalMs, Math.max(10, deadline - now()))
                    await new Promise<void>((resolve) => {
                      const timer = setTimeout(() => {
                        request.signal?.removeEventListener('abort', onAbort)
                        resolve()
                      }, delay)
                      const onAbort = () => {
                        clearTimeout(timer)
                        resolve()
                      }
                      request.signal?.addEventListener('abort', onAbort, { once: true })
                    })
                  }
                }

                outcome =
                  loopError ??
                  parseRemoteProbeOutput(allLines, {
                    machineId: request.machine.id,
                    nonce,
                    batchId: request.batchId,
                    targetIds: request.targetIds,
                    expectedPlatform: request.machine.platform,
                    receivedAtMs: now()
                  })
              }
            }
          }
        }
      } finally {
        let confirmedClosed = false
        if (terminalHandle) {
          const closeOut = await closeSingleHandle(
            envId,
            terminalHandle,
            request.isShuttingDown?.() ? 1200 : 6000
          )
          if (closeOut.ok) {
            confirmedClosed = true
          } else {
            cleanupWarning = { terminalTitle, detail: closeOut.detail }
          }
        } else if (needsUncertainCreateSweep) {
          const sweepOut = await sweepAndCloseUncertainCreate(
            envId,
            worktreeSelector,
            terminalTitle,
            allowDelayedSweepRetry,
            request.isShuttingDown
          )
          confirmedClosed = sweepOut.confirmedClosed
          cleanupWarning = sweepOut.warning
        } else if (definitivePreCreateRefusal) {
          confirmedClosed = true
        }

        if (createAttempted && confirmedClosed) {
          await request.onTerminalConfirmedClosed?.(terminalTitle)
        } else if (createAttempted && !confirmedClosed) {
          await request.onTerminalUnconfirmed?.(
            terminalTitle,
            cleanupWarning?.detail ?? 'cleanup_unconfirmed'
          )
        }
      }

      return cleanupWarning ? { ...outcome, cleanupWarning } : outcome
    }
  }
}
