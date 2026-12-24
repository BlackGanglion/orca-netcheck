import { lookup as dnsLookup } from 'node:dns/promises'
import net from 'node:net'
import { performance } from 'node:perf_hooks'
import tls from 'node:tls'
import type { ServiceTargetMeta } from '../shared/services'
import type {
  ProbeErrorCategory,
  ProbeSample,
  ProbeSampleOutcome,
  ProbeTimingSegments,
  ServiceAggregateStatus,
  ServiceProbeResult
} from '../shared/types'

export type ResolvedAddress = {
  address: string
  family: 4 | 6
}

export type ProbeExecutionOptions = {
  samples: number
  timeoutMs: number
  batchId?: string | null
  spacingMs?: number
  signal?: AbortSignal
  /** Test-only TLS verification override for ephemeral localhost test servers. */
  rejectUnauthorized?: boolean
  /** Injectable single-attempt runner for deterministic unit testing. */
  attemptRunner?: (target: ServiceTargetMeta, options: SingleAttemptOptions) => Promise<ProbeSample>
}

export type SingleAttemptOptions = {
  attempt: number
  timeoutMs: number
  signal?: AbortSignal
  rejectUnauthorized?: boolean
  /** Happy Eyeballs stagger delay before starting alternate address family (default 250 ms). */
  fallbackDelayMs?: number
  /** Test-only hooks for deterministic TCP/DNS timeout & fallback regression testing. */
  resolveAddresses?: (host: string) => Promise<ResolvedAddress[]>
  connectTcp?: (options: { host: string; port: number; family: 4 | 6 }) => net.Socket
}

const MAX_RESPONSE_HEAD_BYTES = 4096
const DEFAULT_SAMPLE_SPACING_MS = 200
const DEFAULT_HAPPY_EYEBALLS_DELAY_MS = 250

export function classifyHttpStatusOutcome(status: number): {
  outcome: ProbeSampleOutcome
  networkReachable: boolean
} {
  if (status >= 200 && status < 400) {
    return { outcome: 'ok', networkReachable: true }
  }
  if (status === 401) {
    return { outcome: 'auth_response', networkReachable: true }
  }
  if (status === 403) {
    return { outcome: 'access_refused', networkReachable: true }
  }
  if (status === 429) {
    return { outcome: 'rate_limited_http', networkReachable: true }
  }
  return { outcome: 'http_error', networkReachable: true }
}

export function classifySocketError(error: unknown): {
  category: ProbeErrorCategory
  code: string | null
} {
  const err = error as NodeJS.ErrnoException | undefined
  const code = typeof err?.code === 'string' ? err.code : null
  const message = typeof err?.message === 'string' ? err.message.toLowerCase() : ''

  if (code === 'PROBE_TIMEOUT' || code === 'ETIMEDOUT' || message.includes('timed out')) {
    return { category: 'timeout', code: code ?? 'PROBE_TIMEOUT' }
  }
  if (code === 'ABORT_ERR' || err?.name === 'AbortError' || message.includes('aborted')) {
    return { category: 'cancelled', code: code ?? 'ABORT_ERR' }
  }
  if (
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    code === 'EAI_FAIL' ||
    code === 'EAI_NONAME'
  ) {
    return { category: 'dns', code }
  }
  if (code === 'ECONNREFUSED') {
    return { category: 'refused', code }
  }
  if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'EOF') {
    return { category: 'reset', code }
  }
  if (
    code === 'ENETUNREACH' ||
    code === 'EHOSTUNREACH' ||
    code === 'ENETDOWN' ||
    code === 'EHOSTDOWN'
  ) {
    return { category: 'network_unreachable', code }
  }
  if (
    (code &&
      (code.startsWith('ERR_TLS') ||
        code.startsWith('CERT_') ||
        code.includes('CERT') ||
        code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
        code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
        code === 'SELF_SIGNED_CERT_IN_CHAIN')) ||
    message.includes('tls') ||
    message.includes('ssl') ||
    message.includes('certificate')
  ) {
    return { category: 'tls', code }
  }
  return { category: 'other', code }
}

function parseHttpStatusLine(buffer: string): number | null {
  const firstLineEnd = buffer.indexOf('\r\n')
  const line = firstLineEnd >= 0 ? buffer.slice(0, firstLineEnd) : buffer
  const match = /^HTTP\/\d(?:\.\d)?\s+(\d{3})\b/.exec(line)
  if (!match) {
    return null
  }
  return Number(match[1])
}

function roundMs(value: number): number {
  return Math.max(0, Math.round(value))
}

function createAbortError(): Error {
  const err = new Error('Probe aborted') as NodeJS.ErrnoException
  err.name = 'AbortError'
  err.code = 'ABORT_ERR'
  return err
}

function createTimeoutError(): Error {
  const err = new Error('Probe timed out') as NodeJS.ErrnoException
  err.code = 'PROBE_TIMEOUT'
  return err
}

async function defaultResolveAddresses(host: string): Promise<ResolvedAddress[]> {
  const ipKind = net.isIP(host)
  if (ipKind === 4 || ipKind === 6) {
    return [{ address: host, family: ipKind }]
  }
  const records = await dnsLookup(host, { all: true, verbatim: true })
  const seen = new Set<string>()
  const unique: ResolvedAddress[] = []
  for (const rec of records) {
    const family = rec.family === 6 ? 6 : 4
    const key = `${family}:${rec.address}`
    if (!seen.has(key)) {
      seen.add(key)
      unique.push({ address: rec.address, family })
    }
  }
  return unique
}

function orderDualStackCandidates(addresses: ResolvedAddress[]): ResolvedAddress[] {
  if (addresses.length <= 1) {
    return addresses
  }
  const v4 = addresses.filter((a) => a.family === 4)
  const v6 = addresses.filter((a) => a.family === 6)
  const ordered: ResolvedAddress[] = []
  const maxLen = Math.max(v4.length, v6.length)
  for (let i = 0; i < maxLen; i += 1) {
    if (addresses[0]!.family === 6) {
      if (v6[i]) ordered.push(v6[i]!)
      if (v4[i]) ordered.push(v4[i]!)
    } else {
      if (v4[i]) ordered.push(v4[i]!)
      if (v6[i]) ordered.push(v6[i]!)
    }
  }
  return ordered.slice(0, 4)
}

/**
 * Happy Eyeballs staggered TCP connect: starts candidate 0 immediately, then starts
 * subsequent candidates after `fallbackDelayMs` (or immediately on fast failure) so
 * a blackholed IPv6 path does not starve a working IPv4 path.
 */
function connectDualStackWithFallback(
  candidates: readonly ResolvedAddress[],
  port: number,
  deadlineSignal: AbortSignal,
  getTerminalError: () => Error,
  connectTcp: (options: { host: string; port: number; family: 4 | 6 }) => net.Socket,
  fallbackDelayMs: number
): Promise<{
  socket: net.Socket
  candidate: ResolvedAddress
  connectStartedAt: number
  connectedAt: number
}> {
  return new Promise((resolve, reject) => {
    if (deadlineSignal.aborted) {
      reject(getTerminalError())
      return
    }
    let settled = false
    let nextIndex = 0
    let pendingCount = 0
    let lastError: unknown = null
    let staggerTimer: ReturnType<typeof setTimeout> | null = null
    const activeSockets = new Set<net.Socket>()

    const cleanupAll = (winner?: net.Socket): void => {
      if (staggerTimer) {
        clearTimeout(staggerTimer)
        staggerTimer = null
      }
      deadlineSignal.removeEventListener('abort', onAbort)
      for (const sock of activeSockets) {
        if (sock !== winner && !sock.destroyed) {
          sock.destroy()
        }
      }
      activeSockets.clear()
    }

    const onAbort = (): void => {
      if (settled) return
      settled = true
      cleanupAll()
      reject(getTerminalError())
    }
    deadlineSignal.addEventListener('abort', onAbort, { once: true })

    const maybeFinishFailure = (): void => {
      if (settled) return
      if (nextIndex >= candidates.length && pendingCount === 0) {
        settled = true
        cleanupAll()
        reject(lastError ?? new Error('TCP connect failed'))
      }
    }

    const startNext = (): void => {
      if (settled || deadlineSignal.aborted || nextIndex >= candidates.length) {
        return
      }
      const candidate = candidates[nextIndex]!
      nextIndex += 1
      pendingCount += 1

      const connectStartedAt = performance.now()
      const socket = connectTcp({ host: candidate.address, port, family: candidate.family })
      activeSockets.add(socket)

      let attemptDone = false
      const detach = (): void => {
        socket.removeListener('connect', onConnect)
        socket.removeListener('error', onError)
        socket.removeListener('close', onClose)
      }

      const onConnect = (): void => {
        if (attemptDone) return
        attemptDone = true
        pendingCount -= 1
        detach()
        if (settled) {
          if (!socket.destroyed) socket.destroy()
          return
        }
        settled = true
        const connectedAt = performance.now()
        cleanupAll(socket)
        resolve({ socket, candidate, connectStartedAt, connectedAt })
      }

      const failAttempt = (err: unknown): void => {
        if (attemptDone) return
        attemptDone = true
        pendingCount -= 1
        detach()
        activeSockets.delete(socket)
        if (!socket.destroyed) socket.destroy()
        lastError = err
        if (settled) return
        if (nextIndex < candidates.length) {
          if (staggerTimer) {
            clearTimeout(staggerTimer)
            staggerTimer = null
          }
          startNext()
        } else {
          maybeFinishFailure()
        }
      }

      const onError = (err: Error): void => failAttempt(err)
      const onClose = (): void => {
        const err = new Error('TCP socket closed before connect') as NodeJS.ErrnoException
        err.code = 'ECONNRESET'
        failAttempt(err)
      }

      socket.once('connect', onConnect)
      socket.once('error', onError)
      socket.once('close', onClose)

      if (nextIndex < candidates.length && !staggerTimer) {
        staggerTimer = setTimeout(() => {
          staggerTimer = null
          startNext()
        }, fallbackDelayMs)
      }
    }

    startNext()
  })
}

export async function runSingleHttpsAttempt(
  target: ServiceTargetMeta,
  options: SingleAttemptOptions
): Promise<ProbeSample> {
  if (options.signal?.aborted) {
    return {
      attempt: options.attempt,
      outcome: 'unreachable',
      networkReachable: false,
      httpStatus: null,
      resolvedFamily: null,
      segments: null,
      latencyMs: null,
      errorCategory: 'cancelled',
      errorCode: 'ABORT_ERR'
    }
  }

  // Single unified deadline governing DNS, TCP connect, TLS handshake, and HTTP TTFB
  const attemptController = new AbortController()
  let timedOut = false
  const getTerminalError = (): Error => (timedOut ? createTimeoutError() : createAbortError())

  const timer = setTimeout(() => {
    timedOut = true
    attemptController.abort()
  }, options.timeoutMs)

  const onOuterAbort = (): void => {
    attemptController.abort()
  }
  options.signal?.addEventListener('abort', onOuterAbort, { once: true })

  const startedAt = performance.now()
  let activeTcpSocket: net.Socket | null = null
  let activeTlsSocket: tls.TLSSocket | null = null

  const destroySockets = (): void => {
    if (activeTlsSocket && !activeTlsSocket.destroyed) {
      activeTlsSocket.destroy()
    }
    if (activeTcpSocket && !activeTcpSocket.destroyed) {
      activeTcpSocket.destroy()
    }
  }

  try {
    const resolveFn = options.resolveAddresses ?? defaultResolveAddresses
    const rawAddresses = await new Promise<ResolvedAddress[]>((resolve, reject) => {
      if (attemptController.signal.aborted) {
        reject(getTerminalError())
        return
      }
      const onAbort = (): void => reject(getTerminalError())
      attemptController.signal.addEventListener('abort', onAbort, { once: true })
      resolveFn(target.host)
        .then((list) => {
          attemptController.signal.removeEventListener('abort', onAbort)
          if (attemptController.signal.aborted) {
            reject(getTerminalError())
            return
          }
          resolve(list)
        })
        .catch((err) => {
          attemptController.signal.removeEventListener('abort', onAbort)
          reject(attemptController.signal.aborted ? getTerminalError() : err)
        })
    })
    const dnsDoneAt = performance.now()

    const candidates = orderDualStackCandidates(rawAddresses)
    if (candidates.length === 0) {
      const err = new Error(`No DNS records for ${target.host}`) as NodeJS.ErrnoException
      err.code = 'ENOTFOUND'
      throw err
    }

    const connectTcp =
      options.connectTcp ??
      ((cfg: { host: string; port: number; family: 4 | 6 }) => net.connect(cfg))
    const fallbackDelayMs = Math.min(
      Math.max(40, options.fallbackDelayMs ?? DEFAULT_HAPPY_EYEBALLS_DELAY_MS),
      Math.max(50, Math.floor(options.timeoutMs / 3))
    )

    const tcpWin = await connectDualStackWithFallback(
      candidates,
      target.port,
      attemptController.signal,
      getTerminalError,
      connectTcp,
      fallbackDelayMs
    )
    activeTcpSocket = tcpWin.socket
    const tcpDoneAt = tcpWin.connectedAt

    const tlsResult = await new Promise<{
      status: number
      tlsDoneAt: number
      firstByteAt: number
    }>((resolve, reject) => {
      if (attemptController.signal.aborted) {
        reject(getTerminalError())
        return
      }
      let settled = false
      let tlsDoneAt = tcpDoneAt
      let headBuffer = ''
      let firstByteAt: number | null = null

      const finishError = (err: unknown): void => {
        if (settled) return
        settled = true
        attemptController.signal.removeEventListener('abort', onAbort)
        destroySockets()
        reject(attemptController.signal.aborted ? getTerminalError() : err)
      }

      const finishSuccess = (status: number, fbAt: number): void => {
        if (settled) return
        settled = true
        attemptController.signal.removeEventListener('abort', onAbort)
        destroySockets()
        resolve({ status, tlsDoneAt, firstByteAt: fbAt })
      }

      const onAbort = (): void => finishError(getTerminalError())
      attemptController.signal.addEventListener('abort', onAbort, { once: true })

      tcpWin.socket.on('error', finishError)
      tcpWin.socket.once('close', () => {
        if (!settled) {
          const err = new Error('TCP closed during TLS/HTTP exchange') as NodeJS.ErrnoException
          err.code = 'ECONNRESET'
          finishError(err)
        }
      })

      const tlsSocket = tls.connect({
        socket: tcpWin.socket,
        servername: net.isIP(target.host) ? undefined : target.host,
        rejectUnauthorized: options.rejectUnauthorized ?? true,
        ALPNProtocols: ['http/1.1']
      })
      activeTlsSocket = tlsSocket

      tlsSocket.on('error', finishError)
      tlsSocket.once('close', () => {
        if (!settled) {
          const err = new Error('Connection closed before HTTP status') as NodeJS.ErrnoException
          err.code = 'ECONNRESET'
          finishError(err)
        }
      })

      tlsSocket.once('secureConnect', () => {
        tlsDoneAt = performance.now()
        if (settled || attemptController.signal.aborted) {
          return
        }
        const hostHeader = target.port === 443 ? target.host : `${target.host}:${target.port}`
        const requestText =
          `GET ${target.path} HTTP/1.1\r\n` +
          `Host: ${hostHeader}\r\n` +
          `User-Agent: Orca-NetCheck/0.1\r\n` +
          `Accept: */*\r\n` +
          `Connection: close\r\n\r\n`
        tlsSocket.write(requestText)
      })

      tlsSocket.on('data', (chunk: Buffer) => {
        if (settled) return
        if (firstByteAt === null) {
          firstByteAt = performance.now()
        }
        headBuffer += chunk.toString('latin1')
        const status = parseHttpStatusLine(headBuffer)
        if (status !== null) {
          finishSuccess(status, firstByteAt)
          return
        }
        if (headBuffer.length >= MAX_RESPONSE_HEAD_BYTES || headBuffer.includes('\r\n')) {
          const err = new Error('Malformed HTTP response status line') as NodeJS.ErrnoException
          err.code = 'INVALID_HTTP_STATUS'
          finishError(err)
        }
      })
    })

    const dnsMs = roundMs(dnsDoneAt - startedAt)
    const tcpMs = roundMs(tcpDoneAt - tcpWin.connectStartedAt)
    const tlsMs = roundMs(tlsResult.tlsDoneAt - tcpDoneAt)
    const ttfbMs = roundMs(tlsResult.firstByteAt - tlsResult.tlsDoneAt)
    const totalMs = roundMs(tlsResult.firstByteAt - startedAt)
    const segments: ProbeTimingSegments = { dnsMs, tcpMs, tlsMs, ttfbMs, totalMs }
    const classified = classifyHttpStatusOutcome(tlsResult.status)

    return {
      attempt: options.attempt,
      outcome: classified.outcome,
      networkReachable: classified.networkReachable,
      httpStatus: tlsResult.status,
      resolvedFamily: tcpWin.candidate.family === 6 ? 'IPv6' : 'IPv4',
      segments,
      latencyMs: totalMs,
      errorCategory: null,
      errorCode: null
    }
  } catch (error) {
    destroySockets()
    const effectiveError = timedOut ? createTimeoutError() : error
    const classified = classifySocketError(effectiveError)
    return {
      attempt: options.attempt,
      outcome: 'unreachable',
      networkReachable: false,
      httpStatus: null,
      resolvedFamily: null,
      segments: null,
      latencyMs: null,
      errorCategory: classified.category,
      errorCode: classified.code
    }
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onOuterAbort)
    destroySockets()
  }
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError())
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(createAbortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function aggregateProbeSamples(
  machineId: string,
  target: ServiceTargetMeta,
  samples: ProbeSample[],
  options?: { checkedAt?: number; batchId?: string | null }
): ServiceProbeResult {
  const attempts = samples.length
  const reachableSamples = samples.filter((s) => s.networkReachable)
  const reachableCount = reachableSamples.length
  const successRate = attempts > 0 ? Math.round((reachableCount / attempts) * 100) : 0

  const latencies = reachableSamples
    .map((s) => s.latencyMs)
    .filter((v): v is number => typeof v === 'number')

  const avgLatencyMs =
    latencies.length > 0
      ? Math.round(latencies.reduce((sum, v) => sum + v, 0) / latencies.length)
      : null
  const minLatencyMs = latencies.length > 0 ? Math.min(...latencies) : null
  const maxLatencyMs = latencies.length > 0 ? Math.max(...latencies) : null
  const rangeMs =
    minLatencyMs !== null && maxLatencyMs !== null ? maxLatencyMs - minLatencyMs : null

  const validSegments = reachableSamples
    .map((s) => s.segments)
    .filter((seg): seg is ProbeTimingSegments => seg !== null)

  const avgSegments: ProbeTimingSegments | null =
    validSegments.length > 0
      ? {
          dnsMs: Math.round(validSegments.reduce((s, x) => s + x.dnsMs, 0) / validSegments.length),
          tcpMs: Math.round(validSegments.reduce((s, x) => s + x.tcpMs, 0) / validSegments.length),
          tlsMs: Math.round(validSegments.reduce((s, x) => s + x.tlsMs, 0) / validSegments.length),
          ttfbMs: Math.round(
            validSegments.reduce((s, x) => s + x.ttfbMs, 0) / validSegments.length
          ),
          totalMs: Math.round(
            validSegments.reduce((s, x) => s + x.totalMs, 0) / validSegments.length
          )
        }
      : null

  const latestHttpStatus =
    [...samples].reverse().find((s) => s.httpStatus !== null)?.httpStatus ?? null
  const resolvedFamily =
    [...samples].reverse().find((s) => s.resolvedFamily !== null)?.resolvedFamily ?? null
  const firstErrorCategory = samples.find((s) => s.errorCategory !== null)?.errorCategory ?? null

  let status: ServiceAggregateStatus
  if (reachableCount === 0) {
    status = 'unreachable'
  } else if (reachableCount < attempts) {
    status = 'degraded'
  } else if (reachableSamples.every((s) => s.outcome === 'ok')) {
    status = 'reachable'
  } else if (reachableSamples.every((s) => s.outcome === 'auth_response' || s.outcome === 'ok')) {
    status = 'auth_response'
  } else if (
    reachableSamples.every(
      (s) => s.outcome === 'access_refused' || s.outcome === 'auth_response' || s.outcome === 'ok'
    )
  ) {
    status = 'access_refused'
  } else {
    status = 'http_error'
  }

  return {
    machineId,
    targetId: target.id,
    targetName: target.name,
    targetHost: target.host,
    batchId: options?.batchId ?? null,
    checkedAt: options?.checkedAt ?? Date.now(),
    directConnection: true,
    resolvedFamily,
    status,
    attempts,
    reachableCount,
    successRate,
    avgLatencyMs,
    minLatencyMs,
    maxLatencyMs,
    rangeMs,
    avgSegments,
    latestHttpStatus,
    errorCategory: status === 'unreachable' || status === 'degraded' ? firstErrorCategory : null,
    samples
  }
}

export async function probeHttpsService(
  machineId: string,
  target: ServiceTargetMeta,
  options: ProbeExecutionOptions
): Promise<ServiceProbeResult> {
  const sampleCount = Math.min(5, Math.max(2, Math.trunc(options.samples)))
  const timeoutMs = Math.min(10_000, Math.max(1500, Math.trunc(options.timeoutMs)))
  const spacingMs = options.spacingMs ?? DEFAULT_SAMPLE_SPACING_MS
  const runner = options.attemptRunner ?? runSingleHttpsAttempt

  const samples: ProbeSample[] = []
  for (let attempt = 1; attempt <= sampleCount; attempt += 1) {
    if (options.signal?.aborted) {
      samples.push({
        attempt,
        outcome: 'unreachable',
        networkReachable: false,
        httpStatus: null,
        resolvedFamily: null,
        segments: null,
        latencyMs: null,
        errorCategory: 'cancelled',
        errorCode: 'ABORT_ERR'
      })
      break
    }

    const sample = await runner(target, {
      attempt,
      timeoutMs,
      signal: options.signal,
      rejectUnauthorized: options.rejectUnauthorized
    })
    samples.push(sample)

    if (attempt < sampleCount && !options.signal?.aborted) {
      try {
        await sleepWithAbort(spacingMs, options.signal)
      } catch {
        break
      }
    }
  }

  return aggregateProbeSamples(machineId, target, samples, {
    checkedAt: Date.now(),
    batchId: options.batchId ?? null
  })
}
