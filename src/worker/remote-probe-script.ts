import { FIXED_SERVICE_MAP, isServiceTargetId, type ServiceTargetId } from '../shared/services.ts'
import type {
  EgressLookupResult,
  LocalNetworkSnapshot,
  ProbeSample,
  RemoteHostIdentity,
  RemoteProbeErrorCode,
  ServiceProbeResult
} from '../shared/types'
import { FALLBACK_EGRESS_PROVIDER, parseEgressResponse, PRIMARY_EGRESS_PROVIDER } from './egress.ts'
import { aggregateProbeSamples, classifyHttpStatusOutcome } from './https-probe.ts'
import { analyzeNetworkInterfaces, type RawNetworkInterfaces } from './network-interfaces.ts'

export const REMOTE_MARKER_BEGIN_PREFIX = '__NC_BEGIN_'
export const REMOTE_MARKER_END_PREFIX = '__NC_END_'
const MAX_DECODED_BYTES = 64 * 1024
const MAX_BASE64_CHARS = 90_000
const NONCE_PATTERN = /^[0-9a-f]{24}$/
const BATCH_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
const BASE64_PATTERN = /^[A-Za-z0-9+/=]+$/

export type RemoteProbeScriptConfig = {
  nonce: string
  batchId: string
  targetIds: readonly ServiceTargetId[]
  samples: number
  timeoutMs: number
  spacingMs?: number
  includeEgress?: boolean
}

export type ParsedRemoteProbeResult =
  | {
      ok: true
      hostIdentity: RemoteHostIdentity
      remoteNetwork: LocalNetworkSnapshot
      results: ServiceProbeResult[]
      egress: EgressLookupResult | null
    }
  | {
      ok: false
      code: RemoteProbeErrorCode
      detail: string
    }

function assertValidIdentifiers(nonce: string, batchId: string): void {
  if (!NONCE_PATTERN.test(nonce)) {
    throw new Error('Invalid remote probe nonce')
  }
  if (!BATCH_ID_PATTERN.test(batchId)) {
    throw new Error('Invalid remote probe batchId')
  }
}

export function normalizePlatformName(platform: string | null | undefined): string | null {
  if (typeof platform !== 'string') {
    return null
  }
  const lower = platform.trim().toLowerCase()
  if (!lower) {
    return null
  }
  if (lower === 'macos' || lower === 'osx') {
    return 'darwin'
  }
  if (lower === 'windows') {
    return 'win32'
  }
  return lower
}

/**
 * Generates a fixed, read-only Node.js script executed on the remote paired host.
 * Measures DNS/TCP/TLS/TTFB strictly on the remote machine (excluding Orca Relay RTT),
 * uses Happy Eyeballs 250ms dual-stack fallback, optionally runs sequential IPinfo -> Cloudflare
 * egress lookup directly from the remote host when enabled, and emits one base64-framed JSON payload.
 */
export function buildRemoteProbePayloadScript(config: RemoteProbeScriptConfig): string {
  assertValidIdentifiers(config.nonce, config.batchId)
  const targetIds = config.targetIds.filter((id): id is ServiceTargetId => isServiceTargetId(id))
  if (targetIds.length === 0) {
    throw new Error('At least one fixed target is required')
  }
  const samples = Math.min(5, Math.max(2, Math.trunc(config.samples)))
  const timeoutMs = Math.min(10_000, Math.max(1500, Math.trunc(config.timeoutMs)))
  const spacingMs = Math.min(500, Math.max(50, Math.trunc(config.spacingMs ?? 200)))

  const fixedTargets = targetIds.map((id) => {
    const meta = FIXED_SERVICE_MAP[id]
    return { id: meta.id, host: meta.host, path: meta.path, port: meta.port }
  })

  const cfgJson = JSON.stringify({
    nonce: config.nonce,
    batchId: config.batchId,
    samples,
    timeoutMs,
    spacingMs,
    includeEgress: config.includeEgress === true,
    targets: fixedTargets
  })

  return `(async()=>{
const os=require('node:os');
const net=require('node:net');
const tls=require('node:tls');
const https=require('node:https');
const dns=require('node:dns').promises;
const {performance}=require('node:perf_hooks');
const cfg=${cfgJson};
const BEGIN=${JSON.stringify(REMOTE_MARKER_BEGIN_PREFIX)}+cfg.nonce+'__';
const END=${JSON.stringify(REMOTE_MARKER_END_PREFIX)}+cfg.nonce+'__';
const emit=(obj)=>{
  const b64=Buffer.from(JSON.stringify(obj),'utf8').toString('base64');
  process.stdout.write('\\n'+BEGIN+b64+END+'\\n');
};
const round=(n)=>Math.max(0,Math.round(n));
const order=(list)=>{
  if(list.length<=1)return list;
  const v4=list.filter(x=>x.family===4),v6=list.filter(x=>x.family===6),out=[];
  const m=Math.max(v4.length,v6.length);
  for(let i=0;i<m;i++){
    if(list[0].family===6){if(v6[i])out.push(v6[i]);if(v4[i])out.push(v4[i]);}
    else{if(v4[i])out.push(v4[i]);if(v6[i])out.push(v6[i]);}
  }
  return out.slice(0,4);
};
const classifyErr=(e)=>{
  const c=e&&typeof e.code==='string'?e.code:null;
  const m=e&&typeof e.message==='string'?e.message.toLowerCase():'';
  if(c==='PROBE_TIMEOUT'||c==='ETIMEDOUT'||m.includes('timed out'))return {cat:'timeout',code:c||'PROBE_TIMEOUT'};
  if(c==='ENOTFOUND'||c==='EAI_AGAIN'||c==='EAI_FAIL'||c==='EAI_NONAME')return {cat:'dns',code:c};
  if(c==='ECONNREFUSED')return {cat:'refused',code:c};
  if(c==='ECONNRESET'||c==='EPIPE'||c==='EOF')return {cat:'reset',code:c};
  if(c==='ENETUNREACH'||c==='EHOSTUNREACH'||c==='ENETDOWN'||c==='EHOSTDOWN')return {cat:'network_unreachable',code:c};
  if((c&&(c.startsWith('ERR_TLS')||c.includes('CERT')))||m.includes('tls')||m.includes('ssl')||m.includes('certificate'))return {cat:'tls',code:c};
  return {cat:'other',code:c};
};
const parseStatus=(s)=>{const i=s.indexOf('\\r\\n');const l=i>=0?s.slice(0,i):s;const m=/^HTTP\\/\\d(?:\\.\\d)?\\s+(\\d{3})\\b/.exec(l);return m?Number(m[1]):null;};
const connectRace=(cands,port,sig,errTimeout)=>{
  return new Promise((res,rej)=>{
    let settled=false,idx=0,pending=0,lastErr=null,stTimer=null;
    const active=new Set();
    const clean=(win)=>{if(stTimer){clearTimeout(stTimer);stTimer=null;}sig.removeEventListener('abort',onA);for(const s of active){if(s!==win&&!s.destroyed)s.destroy();}active.clear();};
    const onA=()=>{if(settled)return;settled=true;clean();rej(errTimeout());};
    sig.addEventListener('abort',onA,{once:true});
    const next=()=>{
      if(settled||sig.aborted||idx>=cands.length)return;
      const cand=cands[idx++];pending++;
      const tStart=performance.now();
      const s=net.connect({host:cand.address,port,family:cand.family});
      active.add(s);
      let done=false;
      const det=()=>{s.removeListener('connect',onC);s.removeListener('error',onE);s.removeListener('close',onCl);};
      const onC=()=>{if(done)return;done=true;pending--;det();if(settled){s.destroy();return;}settled=true;const tEnd=performance.now();clean(s);res({socket:s,cand,tStart,tEnd});};
      const fail=(e)=>{if(done)return;done=true;pending--;det();active.delete(s);s.destroy();lastErr=e;if(settled)return;if(idx<cands.length){if(stTimer){clearTimeout(stTimer);stTimer=null;}next();}else if(pending===0){settled=true;clean();rej(lastErr||new Error('TCP failed'));}};
      const onE=(e)=>fail(e);
      const onCl=()=>{const e=new Error('closed');e.code='ECONNRESET';fail(e);};
      s.once('connect',onC);s.once('error',onE);s.once('close',onCl);
      if(idx<cands.length&&!stTimer){stTimer=setTimeout(()=>{stTimer=null;next();},250);}
    };
    next();
  });
};
const attemptOne=async(t,attempt)=>{
  const ac=new AbortController();
  let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;ac.abort();},cfg.timeoutMs);
  const t0=performance.now();
  let tcpSock=null,tlsSock=null;
  const kill=()=>{if(tlsSock&&!tlsSock.destroyed)tlsSock.destroy();if(tcpSock&&!tcpSock.destroyed)tcpSock.destroy();};
  const errTimeout=()=>{const e=new Error('Probe timed out');e.code='PROBE_TIMEOUT';return e;};
  try{
    const raw=await new Promise((res,rej)=>{
      const onA=()=>rej(errTimeout());
      ac.signal.addEventListener('abort',onA,{once:true});
      dns.lookup(t.host,{all:true,verbatim:true}).then(r=>{ac.signal.removeEventListener('abort',onA);res(r.map(x=>({address:x.address,family:x.family===6?6:4})));}).catch(e=>{ac.signal.removeEventListener('abort',onA);rej(ac.signal.aborted?errTimeout():e);});
    });
    const tDns=performance.now();
    const cands=order(raw);
    if(!cands.length){const e=new Error('ENOTFOUND');e.code='ENOTFOUND';throw e;}
    const win=await connectRace(cands,t.port,ac.signal,errTimeout);
    tcpSock=win.socket;
    const tTcp=win.tEnd;
    const r=await new Promise((res,rej)=>{
      let done=false,tTls=tTcp,buf='',fb=null;
      const fail=(e)=>{if(done)return;done=true;ac.signal.removeEventListener('abort',onA);kill();rej(ac.signal.aborted?errTimeout():e);};
      const ok=(st,fbAt)=>{if(done)return;done=true;ac.signal.removeEventListener('abort',onA);kill();res({st,tTls,fbAt});};
      const onA=()=>fail(errTimeout());
      ac.signal.addEventListener('abort',onA,{once:true});
      tcpSock.on('error',fail);
      tcpSock.once('close',()=>{if(!done){const e=new Error('reset');e.code='ECONNRESET';fail(e);}});
      tlsSock=tls.connect({socket:tcpSock,servername:t.host,rejectUnauthorized:true,ALPNProtocols:['http/1.1']});
      tlsSock.on('error',fail);
      tlsSock.once('close',()=>{if(!done){const e=new Error('reset');e.code='ECONNRESET';fail(e);}});
      tlsSock.once('secureConnect',()=>{
        tTls=performance.now();
        if(done||ac.signal.aborted)return;
        tlsSock.write('GET '+t.path+' HTTP/1.1\\r\\nHost: '+t.host+'\\r\\nUser-Agent: Orca-NetCheck/0.1\\r\\nAccept: */*\\r\\nConnection: close\\r\\n\\r\\n');
      });
      tlsSock.on('data',(ch)=>{
        if(done)return;
        if(fb===null)fb=performance.now();
        buf+=ch.toString('latin1');
        const st=parseStatus(buf);
        if(st!==null){ok(st,fb);return;}
        if(buf.length>=4096||buf.includes('\\r\\n')){const e=new Error('bad http');e.code='INVALID_HTTP_STATUS';fail(e);}
      });
    });
    const seg={dnsMs:round(tDns-t0),tcpMs:round(tTcp-win.tStart),tlsMs:round(r.tTls-tTcp),ttfbMs:round(r.fbAt-r.tTls),totalMs:round(r.fbAt-t0)};
    return {attempt,httpStatus:r.st,resolvedFamily:win.cand.family===6?'IPv6':'IPv4',segments:seg,latencyMs:seg.totalMs,errorCategory:null,errorCode:null};
  }catch(e){
    kill();
    const ce=classifyErr(timedOut?errTimeout():e);
    return {attempt,httpStatus:null,resolvedFamily:null,segments:null,latencyMs:null,errorCategory:ce.cat,errorCode:ce.code};
  }finally{clearTimeout(timer);kill();}
};
const runTarget=async(t)=>{
  const list=[];
  for(let a=1;a<=cfg.samples;a++){
    list.push(await attemptOne(t,a));
    if(a<cfg.samples)await new Promise(r=>setTimeout(r,cfg.spacingMs));
  }
  return {targetId:t.id,checkedAt:Date.now(),samples:list};
};
const fetchGet=(url,accept,ms)=>new Promise((res)=>{
  let done=false;
  const fin=(v)=>{if(done)return;done=true;clearTimeout(tm);res(v);};
  const req=https.get(url,{headers:{Accept:accept,'User-Agent':'Orca-NetCheck/0.1'}},(resp)=>{
    const st=resp.statusCode||0;
    if(st<200||st>=300){resp.resume();fin({ok:false,status:st,body:''});return;}
    const chunks=[];let len=0;
    resp.on('data',(c)=>{if(len<16384){chunks.push(c.subarray(0,16384-len));len+=c.length;}if(len>=16384){resp.destroy();}});
    resp.on('end',()=>fin({ok:true,status:st,body:Buffer.concat(chunks).toString('utf8')}));
    resp.on('close',()=>fin({ok:true,status:st,body:Buffer.concat(chunks).toString('utf8')}));
    resp.on('error',()=>fin({ok:false,status:st,body:''}));
  });
  req.on('error',(e)=>fin({ok:false,status:0,code:e&&e.code?e.code:'ERR',body:''}));
  const tm=setTimeout(()=>{req.destroy();fin({ok:false,status:0,code:'TIMEOUT',body:''});},ms);
});
const lookupEgressRemote=async()=>{
  const r1=await fetchGet(${JSON.stringify(PRIMARY_EGRESS_PROVIDER.endpoint)},'application/json',Math.min(cfg.timeoutMs,4000));
  if(r1.ok){
    try{const j=JSON.parse(r1.body);if(j&&typeof j.ip==='string'&&/^[0-9a-fA-F:.]{3,45}$/.test(j.ip.trim())){return {providerId:'ipinfo',fallbackUsed:false,raw:r1.body.slice(0,4096),checkedAt:Date.now()};}}catch{}
  }
  const r2=await fetchGet(${JSON.stringify(FALLBACK_EGRESS_PROVIDER.endpoint)},'text/plain',Math.min(cfg.timeoutMs,4000));
  if(r2.ok){return {providerId:'cloudflare-trace',fallbackUsed:true,raw:r2.body.slice(0,4096),checkedAt:Date.now()};}
  return {providerId:'cloudflare-trace',fallbackUsed:true,errorStatus:r2.status||r1.status||0,errorCode:r2.code||r1.code||'ERR',checkedAt:Date.now()};
};
const out=new Array(cfg.targets.length);
let cur=0;
const workers=Array.from({length:Math.min(2,cfg.targets.length)},async()=>{
  while(cur<cfg.targets.length){const i=cur++;out[i]=await runTarget(cfg.targets[i]);}
});
await Promise.all(workers);
const egress=cfg.includeEgress?await lookupEgressRemote():null;
const rawIfaces=os.networkInterfaces();
const safeIfaces={};
for(const [k,arr] of Object.entries(rawIfaces)){
  if(!Array.isArray(arr))continue;
  safeIfaces[k]=arr.filter(x=>x&&!x.internal).map(x=>({address:x.address,family:x.family,internal:false}));
}
emit({v:1,ok:true,nonce:cfg.nonce,batchId:cfg.batchId,host:{hostname:os.hostname(),platform:process.platform,arch:process.arch},checkedAt:Date.now(),interfaces:safeIfaces,targets:out,egress});
})().catch(()=>{});`
}

/**
 * Builds a fixed POSIX shell command for the temporary paired terminal (macOS/Linux only):
 * changes to user home, checks for `node`, runs the base64-encoded fixed probe script via argv
 * (never interpolating untrusted strings), and emits a structured `missing_tool` marker using
 * the same `__NC_BEGIN_`/`__NC_END_` markers expected by the parser if node is absent.
 */
export function buildRemoteShellCommand(
  platform: string | null,
  scriptBase64: string,
  nonce: string,
  batchId: string
): string {
  assertValidIdentifiers(nonce, batchId)
  if (!BASE64_PATTERN.test(scriptBase64)) {
    throw new Error('Invalid base64 payload for remote probe')
  }
  if (normalizePlatformName(platform) === 'win32') {
    throw new Error('Windows paired remote hosts are not currently supported')
  }

  const missingPayload = Buffer.from(
    JSON.stringify({ v: 1, ok: false, errorCode: 'missing_tool', nonce, batchId }),
    'utf8'
  ).toString('base64')

  // Keep the temporary shell alive until the adapter reads the stream and closes the tab in finally
  // (exiting immediately clears Orca's terminal stream buffer). Split BEGIN/END in printf args so
  // PTY command echo never matches the output frame markers prematurely.
  return (
    `cd ~ && if command -v node >/dev/null 2>&1; then ` +
    `node -e "require('node:vm').runInThisContext(Buffer.from(process.argv[1],'base64').toString('utf8'))" '${scriptBase64}'; ` +
    `else printf '\\n__NC_%s_%s__\\n%s\\n__NC_%s_%s__\\n' 'BEGIN' '${nonce}' '${missingPayload}' 'END' '${nonce}'; fi`
  )
}

function asObj(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asNonNegInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : null
}

function validateErrorCategory(value: unknown): ProbeSample['errorCategory'] {
  switch (value) {
    case 'timeout':
    case 'dns':
    case 'refused':
    case 'reset':
    case 'tls':
    case 'network_unreachable':
    case 'cancelled':
    case 'other':
      return value
    default:
      return null
  }
}

function parseRemoteEgressBlock(
  machineId: string,
  rawEgress: unknown,
  receivedAtMs: number
): EgressLookupResult | null {
  const obj = asObj(rawEgress)
  if (!obj) {
    return null
  }
  const providerId = obj.providerId === 'cloudflare-trace' ? 'cloudflare-trace' : 'ipinfo'
  const provider =
    providerId === 'cloudflare-trace' ? FALLBACK_EGRESS_PROVIDER : PRIMARY_EGRESS_PROVIDER
  // Always use local receipt time so a skewed remote clock cannot extend cache TTL
  const checkedAt = receivedAtMs
  const fallbackUsed = obj.fallbackUsed === true

  if (typeof obj.raw === 'string') {
    const parsed = parseEgressResponse(providerId, obj.raw)
    if (parsed && parsed.ip) {
      return {
        machineId,
        providerId,
        providerName: provider.name,
        providerEndpoint: provider.endpoint,
        fallbackUsed,
        checkedAt,
        ip: parsed.ip,
        region: parsed.region,
        isp: parsed.isp,
        errorCode: null,
        errorDetail: null
      }
    }
    return {
      machineId,
      providerId,
      providerName: provider.name,
      providerEndpoint: provider.endpoint,
      fallbackUsed,
      checkedAt,
      ip: null,
      region: null,
      isp: null,
      errorCode: 'invalid_response',
      errorDetail: 'missing_valid_ip'
    }
  }

  const errStatus = typeof obj.errorStatus === 'number' ? obj.errorStatus : 0
  const errCodeRaw = typeof obj.errorCode === 'string' ? obj.errorCode : ''
  return {
    machineId,
    providerId,
    providerName: provider.name,
    providerEndpoint: provider.endpoint,
    fallbackUsed,
    checkedAt,
    ip: null,
    region: null,
    isp: null,
    errorCode:
      errStatus === 429
        ? 'rate_limited'
        : errCodeRaw === 'TIMEOUT'
          ? 'timeout'
          : errStatus > 0
            ? 'http_error'
            : 'other',
    errorDetail: errStatus > 0 ? `HTTP ${errStatus}` : errCodeRaw || 'lookup_failed'
  }
}

/**
 * Extracts and strictly validates the nonce-framed base64 JSON payload from terminal lines.
 * Strips PTY line-wrapping whitespace, enforces size bounds, verifies nonce/batchId/target allowlist,
 * and discards all raw terminal text so prompts/secrets are never persisted or exposed.
 */
const ANSI_CSI_PATTERN = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;?]*[A-Za-z]`, 'g')

function compactTerminalLines(rawLines: readonly string[]): string {
  return rawLines.join('').replace(ANSI_CSI_PATTERN, '').replace(/\s+/g, '')
}

export function hasCompleteRemoteProbeFrame(rawLines: readonly string[], nonce: string): boolean {
  const begin = `${REMOTE_MARKER_BEGIN_PREFIX}${nonce}__`
  const end = `${REMOTE_MARKER_END_PREFIX}${nonce}__`
  const compact = compactTerminalLines(rawLines)
  const endIdx = compact.lastIndexOf(end)
  if (endIdx < 0) {
    return false
  }
  return compact.lastIndexOf(begin, endIdx) >= 0
}

export function parseRemoteProbeOutput(
  rawLines: readonly string[],
  expected: {
    machineId: string
    nonce: string
    batchId: string
    targetIds: readonly ServiceTargetId[]
    expectedPlatform?: string | null
    receivedAtMs?: number
  }
): ParsedRemoteProbeResult {
  assertValidIdentifiers(expected.nonce, expected.batchId)
  const begin = `${REMOTE_MARKER_BEGIN_PREFIX}${expected.nonce}__`
  const end = `${REMOTE_MARKER_END_PREFIX}${expected.nonce}__`

  const compact = compactTerminalLines(rawLines)
  const endIdx = compact.lastIndexOf(end)
  if (endIdx < 0) {
    return { ok: false, code: 'invalid_output', detail: 'missing_end_marker' }
  }
  const beginIdx = compact.lastIndexOf(begin, endIdx)
  if (beginIdx < 0) {
    return { ok: false, code: 'invalid_output', detail: 'missing_begin_marker' }
  }

  const compactB64 = compact.slice(beginIdx + begin.length, endIdx)
  if (compactB64.length === 0 || compactB64.length > MAX_BASE64_CHARS) {
    return { ok: false, code: 'invalid_output', detail: 'payload_size_out_of_bounds' }
  }
  if (!BASE64_PATTERN.test(compactB64)) {
    return { ok: false, code: 'invalid_output', detail: 'invalid_base64_charset' }
  }

  const decodedBuf = Buffer.from(compactB64, 'base64')
  if (decodedBuf.byteLength > MAX_DECODED_BYTES) {
    return { ok: false, code: 'invalid_output', detail: 'decoded_payload_too_large' }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(decodedBuf.toString('utf8'))
  } catch {
    return { ok: false, code: 'invalid_output', detail: 'invalid_json' }
  }

  const root = asObj(parsed)
  if (!root || root.v !== 1) {
    return { ok: false, code: 'invalid_output', detail: 'unsupported_schema_version' }
  }
  if (root.nonce !== expected.nonce || root.batchId !== expected.batchId) {
    return { ok: false, code: 'invalid_output', detail: 'nonce_or_batch_mismatch' }
  }
  if (root.ok === false) {
    if (root.errorCode === 'missing_tool') {
      return { ok: false, code: 'missing_tool', detail: 'node_not_found' }
    }
    return { ok: false, code: 'failed', detail: 'remote_script_error' }
  }

  const hostObj = asObj(root.host)
  const hostName =
    typeof hostObj?.hostname === 'string' && hostObj.hostname.trim().length > 0
      ? hostObj.hostname.trim().slice(0, 128)
      : null
  const hostPlatform =
    typeof hostObj?.platform === 'string' && hostObj.platform.trim().length > 0
      ? hostObj.platform.trim().slice(0, 32)
      : null
  const hostArch =
    typeof hostObj?.arch === 'string' && hostObj.arch.trim().length > 0
      ? hostObj.arch.trim().slice(0, 32)
      : 'unknown'
  if (!hostName || !hostPlatform) {
    return { ok: false, code: 'invalid_output', detail: 'missing_host_identity' }
  }
  const normalizedExpectedPlatform = normalizePlatformName(expected.expectedPlatform)
  const normalizedReportedPlatform = normalizePlatformName(hostPlatform)
  if (
    normalizedExpectedPlatform &&
    normalizedReportedPlatform &&
    normalizedReportedPlatform !== normalizedExpectedPlatform
  ) {
    return { ok: false, code: 'invalid_output', detail: 'host_platform_mismatch' }
  }

  // Always stamp with local receipt time so remote clock skew cannot poison staleness or TTL
  const receivedAtMs =
    typeof expected.receivedAtMs === 'number' && Number.isFinite(expected.receivedAtMs)
      ? Math.trunc(expected.receivedAtMs)
      : Date.now()

  const expectedSet = new Set<ServiceTargetId>(expected.targetIds)
  const rawTargets = Array.isArray(root.targets) ? root.targets : null
  if (!rawTargets || rawTargets.length === 0) {
    return { ok: false, code: 'invalid_output', detail: 'missing_target_results' }
  }

  const results: ServiceProbeResult[] = []
  const seenTargets = new Set<ServiceTargetId>()

  for (const item of rawTargets) {
    const rec = asObj(item)
    if (!rec || !isServiceTargetId(rec.targetId) || !expectedSet.has(rec.targetId)) {
      return { ok: false, code: 'invalid_output', detail: 'unexpected_target_id' }
    }
    if (seenTargets.has(rec.targetId)) {
      return { ok: false, code: 'invalid_output', detail: 'duplicate_target_id' }
    }
    seenTargets.add(rec.targetId)

    const rawSamples = Array.isArray(rec.samples) ? rec.samples : null
    if (!rawSamples || rawSamples.length === 0 || rawSamples.length > 5) {
      return { ok: false, code: 'invalid_output', detail: 'invalid_sample_count' }
    }

    const samples: ProbeSample[] = []
    for (let idx = 0; idx < rawSamples.length; idx += 1) {
      const sObj = asObj(rawSamples[idx])
      if (!sObj) {
        return { ok: false, code: 'invalid_output', detail: 'invalid_sample_record' }
      }
      const httpStatus =
        typeof sObj.httpStatus === 'number' &&
        Number.isInteger(sObj.httpStatus) &&
        sObj.httpStatus >= 100 &&
        sObj.httpStatus <= 599
          ? sObj.httpStatus
          : null

      const segObj = asObj(sObj.segments)
      const segments =
        segObj !== null
          ? (() => {
              const dnsMs = asNonNegInt(segObj.dnsMs)
              const tcpMs = asNonNegInt(segObj.tcpMs)
              const tlsMs = asNonNegInt(segObj.tlsMs)
              const ttfbMs = asNonNegInt(segObj.ttfbMs)
              const totalMs = asNonNegInt(segObj.totalMs)
              if (
                dnsMs === null ||
                tcpMs === null ||
                tlsMs === null ||
                ttfbMs === null ||
                totalMs === null
              ) {
                return null
              }
              return { dnsMs, tcpMs, tlsMs, ttfbMs, totalMs }
            })()
          : null

      if (httpStatus !== null) {
        const classified = classifyHttpStatusOutcome(httpStatus)
        samples.push({
          attempt: idx + 1,
          outcome: classified.outcome,
          networkReachable: classified.networkReachable,
          httpStatus,
          resolvedFamily:
            sObj.resolvedFamily === 'IPv6'
              ? 'IPv6'
              : sObj.resolvedFamily === 'IPv4'
                ? 'IPv4'
                : null,
          segments,
          latencyMs: asNonNegInt(sObj.latencyMs) ?? segments?.totalMs ?? null,
          errorCategory: null,
          errorCode: null
        })
      } else {
        samples.push({
          attempt: idx + 1,
          outcome: 'unreachable',
          networkReachable: false,
          httpStatus: null,
          resolvedFamily: null,
          segments: null,
          latencyMs: null,
          errorCategory: validateErrorCategory(sObj.errorCategory) ?? 'other',
          errorCode: typeof sObj.errorCode === 'string' ? sObj.errorCode.slice(0, 48) : null
        })
      }
    }

    results.push(
      aggregateProbeSamples(expected.machineId, FIXED_SERVICE_MAP[rec.targetId], samples, {
        checkedAt: receivedAtMs,
        batchId: expected.batchId
      })
    )
  }

  if (seenTargets.size !== expectedSet.size) {
    return { ok: false, code: 'invalid_output', detail: 'incomplete_target_results' }
  }

  const rawIfaces = asObj(root.interfaces) ?? {}
  const remoteNetwork = analyzeNetworkInterfaces(rawIfaces as RawNetworkInterfaces, {
    nowMs: receivedAtMs,
    platform: hostPlatform
  })
  const egress = parseRemoteEgressBlock(expected.machineId, root.egress, receivedAtMs)

  return {
    ok: true,
    hostIdentity: {
      hostname: hostName,
      platform: hostPlatform,
      arch: hostArch,
      verifiedAt: receivedAtMs
    },
    remoteNetwork,
    results,
    egress
  }
}
