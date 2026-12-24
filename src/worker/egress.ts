import type {
  EgressErrorCode,
  EgressLookupResult,
  EgressProviderId,
  EgressProviderInfo
} from '../shared/types'

export const PRIMARY_EGRESS_PROVIDER: EgressProviderInfo = {
  id: 'ipinfo',
  name: 'IPinfo',
  endpoint: 'https://ipinfo.io/json',
  providesIsp: true
}

export const FALLBACK_EGRESS_PROVIDER: EgressProviderInfo = {
  id: 'cloudflare-trace',
  name: 'Cloudflare Trace',
  endpoint: 'https://www.cloudflare.com/cdn-cgi/trace',
  providesIsp: false
}

export const EGRESS_PROVIDERS: readonly EgressProviderInfo[] = [
  PRIMARY_EGRESS_PROVIDER,
  FALLBACK_EGRESS_PROVIDER
] as const

const MAX_EGRESS_BODY_BYTES = 16_384

export function getEgressProvider(id: EgressProviderId): EgressProviderInfo {
  return id === 'cloudflare-trace' ? FALLBACK_EGRESS_PROVIDER : PRIMARY_EGRESS_PROVIDER
}

export type EgressFetchResponse = {
  ok: boolean
  status: number
  body?: ReadableStream<Uint8Array> | null
  text(): Promise<string>
}

export type EgressFetchLike = (url: string, init: RequestInit) => Promise<EgressFetchResponse>

function sanitizeField(value: unknown, maxLen = 80): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const cleaned = value.replace(/[\r\n\t]+/g, ' ').trim()
  if (!cleaned) {
    return null
  }
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned
}

function isValidIpString(value: string): boolean {
  return /^[0-9a-fA-F:.]{3,45}$/.test(value)
}

function joinRegionParts(parts: Array<string | null>): string | null {
  const unique: string[] = []
  for (const part of parts) {
    if (part && !unique.includes(part)) {
      unique.push(part)
    }
  }
  return unique.length > 0 ? unique.join(' · ') : null
}

async function readBoundedText(response: EgressFetchResponse, maxBytes: number): Promise<string> {
  if (!response.body) {
    const text = await response.text()
    return text.slice(0, maxBytes)
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read()
      if (done || !value) {
        break
      }
      const remaining = maxBytes - total
      if (value.byteLength <= remaining) {
        chunks.push(value)
        total += value.byteLength
      } else {
        chunks.push(value.subarray(0, remaining))
        total += remaining
        await reader.cancel()
        break
      }
    }
  } finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged)
}

/**
 * Parses IPinfo JSON or Cloudflare Trace plain text.
 * Cloudflare Trace strictly uses `ip` and `loc` only (never infers city from `colo` and never mixes sources).
 */
export function parseEgressResponse(
  providerId: EgressProviderId,
  rawText: string
): { ip: string | null; region: string | null; isp: string | null } | null {
  if (providerId === 'cloudflare-trace') {
    const map = new Map<string, string>()
    for (const line of rawText.split(/\r?\n/)) {
      const idx = line.indexOf('=')
      if (idx > 0) {
        map.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim())
      }
    }
    const ip = sanitizeField(map.get('ip'), 64)
    if (!ip || !isValidIpString(ip)) {
      return null
    }
    // Strictly `loc` only; never use `colo` to infer city
    const loc = sanitizeField(map.get('loc'), 24)
    const region = loc && loc.toUpperCase() !== 'XX' ? loc.toUpperCase() : null
    return { ip, region, isp: null }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') {
    return null
  }
  const obj = parsed as Record<string, unknown>
  const ip = sanitizeField(obj.ip, 64)
  if (!ip || !isValidIpString(ip)) {
    return null
  }
  const region = joinRegionParts([
    sanitizeField(obj.country, 24),
    sanitizeField(obj.region, 40),
    sanitizeField(obj.city, 40)
  ])
  const isp = sanitizeField(obj.org, 80)
  return { ip, region, isp }
}

function classifyFetchError(error: unknown): { code: EgressErrorCode; detail: string } {
  const err = error as NodeJS.ErrnoException & { cause?: NodeJS.ErrnoException }
  const code = err?.cause?.code ?? err?.code ?? ''
  const message = err?.message ?? 'Unknown error'

  if (err?.name === 'AbortError' || code === 'ABORT_ERR') {
    return { code: 'cancelled', detail: 'aborted' }
  }
  if (
    code === 'ETIMEDOUT' ||
    err?.name === 'TimeoutError' ||
    message.toLowerCase().includes('timeout')
  ) {
    return { code: 'timeout', detail: 'timeout' }
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return { code: 'dns', detail: code }
  }
  if (code === 'ENETUNREACH' || code === 'EHOSTUNREACH') {
    return { code: 'network_unreachable', detail: code }
  }
  if (code.includes('CERT') || code.startsWith('ERR_TLS')) {
    return { code: 'tls', detail: code }
  }
  return { code: 'other', detail: code || message.slice(0, 60) }
}

async function fetchSingleProvider(options: {
  machineId: string
  provider: EgressProviderInfo
  fallbackUsed: boolean
  timeoutMs: number
  signal?: AbortSignal
  fetchImpl: EgressFetchLike
}): Promise<EgressLookupResult> {
  const checkedAt = Date.now()
  if (options.signal?.aborted) {
    return {
      machineId: options.machineId,
      providerId: options.provider.id,
      providerName: options.provider.name,
      providerEndpoint: options.provider.endpoint,
      fallbackUsed: options.fallbackUsed,
      checkedAt,
      ip: null,
      region: null,
      isp: null,
      errorCode: 'cancelled',
      errorDetail: 'aborted'
    }
  }

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, options.timeoutMs)

  const onOuterAbort = (): void => controller.abort()
  options.signal?.addEventListener('abort', onOuterAbort, { once: true })

  try {
    const response = await options.fetchImpl(options.provider.endpoint, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      headers: {
        Accept: options.provider.id === 'cloudflare-trace' ? 'text/plain' : 'application/json',
        'User-Agent': 'Orca-NetCheck/0.1'
      },
      signal: controller.signal
    })

    if (!response.ok) {
      return {
        machineId: options.machineId,
        providerId: options.provider.id,
        providerName: options.provider.name,
        providerEndpoint: options.provider.endpoint,
        fallbackUsed: options.fallbackUsed,
        checkedAt,
        ip: null,
        region: null,
        isp: null,
        errorCode: response.status === 429 ? 'rate_limited' : 'http_error',
        errorDetail: `HTTP ${response.status}`
      }
    }

    const body = await readBoundedText(response, MAX_EGRESS_BODY_BYTES)
    const parsed = parseEgressResponse(options.provider.id, body)
    if (!parsed || !parsed.ip) {
      return {
        machineId: options.machineId,
        providerId: options.provider.id,
        providerName: options.provider.name,
        providerEndpoint: options.provider.endpoint,
        fallbackUsed: options.fallbackUsed,
        checkedAt,
        ip: null,
        region: null,
        isp: null,
        errorCode: 'invalid_response',
        errorDetail: 'missing_valid_ip'
      }
    }

    return {
      machineId: options.machineId,
      providerId: options.provider.id,
      providerName: options.provider.name,
      providerEndpoint: options.provider.endpoint,
      fallbackUsed: options.fallbackUsed,
      checkedAt,
      ip: parsed.ip,
      region: parsed.region,
      isp: parsed.isp,
      errorCode: null,
      errorDetail: null
    }
  } catch (error) {
    const classified = timedOut
      ? { code: 'timeout' as const, detail: 'timeout' }
      : classifyFetchError(error)
    return {
      machineId: options.machineId,
      providerId: options.provider.id,
      providerName: options.provider.name,
      providerEndpoint: options.provider.endpoint,
      fallbackUsed: options.fallbackUsed,
      checkedAt,
      ip: null,
      region: null,
      isp: null,
      errorCode: classified.code,
      errorDetail: classified.detail
    }
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onOuterAbort)
  }
}

/**
 * Sequential public egress lookup:
 * 1. Requests IPinfo (https://ipinfo.io/json) first.
 * 2. Falls back sequentially to Cloudflare Trace (https://www.cloudflare.com/cdn-cgi/trace)
 *    ONLY on timeout, HTTP 429, error, or missing valid IP (never parallel, never on cancel).
 * 3. Minimal GET with credentials omitted; never sends hostname or LAN info.
 */
export async function lookupPublicEgress(options: {
  machineId: string
  timeoutMs?: number
  signal?: AbortSignal
  fetchImpl?: EgressFetchLike
}): Promise<EgressLookupResult> {
  const timeoutMs = Math.min(8000, Math.max(1500, options.timeoutMs ?? 4000))
  const fetchImpl: EgressFetchLike = options.fetchImpl ?? (globalThis.fetch as EgressFetchLike)

  const primary = await fetchSingleProvider({
    machineId: options.machineId,
    provider: PRIMARY_EGRESS_PROVIDER,
    fallbackUsed: false,
    timeoutMs,
    signal: options.signal,
    fetchImpl
  })

  if (!primary.errorCode && primary.ip) {
    return primary
  }

  // Never trigger fallback when cancelled or aborted
  if (primary.errorCode === 'cancelled' || options.signal?.aborted) {
    return primary
  }

  return fetchSingleProvider({
    machineId: options.machineId,
    provider: FALLBACK_EGRESS_PROVIDER,
    fallbackUsed: true,
    timeoutMs,
    signal: options.signal,
    fetchImpl
  })
}
