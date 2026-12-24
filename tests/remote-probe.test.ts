import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'
import { formatHttpStatusSummary } from '../src/i18n/format.ts'
import type { MachineInfo } from '../src/shared/types.ts'
import { buildConnectionEvidence } from '../src/worker/connection-path.ts'
import { createOrcaRemoteProbeAdapter } from '../src/worker/remote-probe-adapter.ts'
import {
  buildRemoteProbePayloadScript,
  buildRemoteShellCommand,
  hasCompleteRemoteProbeFrame,
  parseRemoteProbeOutput,
  REMOTE_MARKER_BEGIN_PREFIX,
  REMOTE_MARKER_END_PREFIX
} from '../src/worker/remote-probe-script.ts'

const PAIRED_MACHINE: MachineInfo = {
  id: 'runtime:env-123',
  label: 'build-linux',
  kind: 'paired-runtime',
  icon: 'server',
  hostId: 'runtime:env-123',
  platform: 'linux',
  workspaceCount: 1,
  connected: true,
  lastSeenAt: null,
  source: 'orca-cli',
  capability: { supported: true, canOptInRemote: true, code: 'paired-remote-enabled' },
  evidence: buildConnectionEvidence({
    kind: 'paired-runtime',
    label: 'build-linux',
    endpoint: 'orca-relay:relay-nrt-01',
    connected: true,
    remoteProbeEnabled: true,
    source: 'orca-cli',
    tailscaleStatus: null
  })
}

const VALID_NONCE = '0123456789abcdef01234567'
const VALID_BATCH = 'batch-1700000000-1'

function encodePayload(overrides: Record<string, unknown> = {}): string {
  return Buffer.from(
    JSON.stringify({
      v: 1,
      ok: true,
      nonce: VALID_NONCE,
      batchId: VALID_BATCH,
      host: { hostname: 'build-linux', platform: 'linux', arch: 'x64' },
      checkedAt: 1_700_000_000_000,
      interfaces: {
        eth0: [{ address: '10.20.0.5', family: 'IPv4', internal: false }]
      },
      targets: [
        {
          targetId: 'github',
          checkedAt: 1_700_000_000_000,
          samples: [
            {
              attempt: 1,
              httpStatus: 200,
              resolvedFamily: 'IPv4',
              segments: { dnsMs: 4, tcpMs: 10, tlsMs: 20, ttfbMs: 30, totalMs: 64 },
              latencyMs: 64,
              errorCategory: null,
              errorCode: null
            }
          ]
        }
      ],
      egress: null,
      ...overrides
    }),
    'utf8'
  ).toString('base64')
}

test('builds safe POSIX shell command, detects real missing node via /bin/sh, and refuses Windows', () => {
  const script = buildRemoteProbePayloadScript({
    nonce: VALID_NONCE,
    batchId: VALID_BATCH,
    targetIds: ['github', 'openai'],
    samples: 2,
    timeoutMs: 3000,
    includeEgress: false
  })
  assert.ok(
    script.includes('User-Agent: Orca-NetCheck/0.1'),
    'Remote probe script must send a valid User-Agent header (required by api.github.com)'
  )
  const b64 = Buffer.from(script, 'utf8').toString('base64')
  const cmd = buildRemoteShellCommand('linux', b64, VALID_NONCE, VALID_BATCH)
  assert.ok(cmd.startsWith('cd ~ &&'))
  assert.ok(cmd.includes('command -v node'))
  // Echoed command text MUST NOT contain contiguous begin/end markers
  assert.ok(!cmd.includes(`${REMOTE_MARKER_BEGIN_PREFIX}${VALID_NONCE}__`))
  assert.ok(!cmd.includes(`${REMOTE_MARKER_END_PREFIX}${VALID_NONCE}__`))

  assert.throws(() => buildRemoteShellCommand('linux', b64, 'bad;rm -rf /', VALID_BATCH))
  assert.throws(() => buildRemoteShellCommand('linux', 'not base64!!', VALID_NONCE, VALID_BATCH))
  // P2-2: Windows remotes explicitly unsupported
  assert.throws(() => buildRemoteShellCommand('win32', b64, VALID_NONCE, VALID_BATCH), /Windows/)

  // P2-1 regression: run the ACTUAL shell command with node hidden from PATH
  if (process.platform !== 'win32') {
    const stdout = execFileSync('/bin/sh', ['-c', cmd], {
      env: { HOME: process.env.HOME ?? '/tmp', PATH: '/nonexistent' },
      encoding: 'utf8'
    })
    const lines = stdout.split('\n')
    assert.equal(hasCompleteRemoteProbeFrame(lines, VALID_NONCE), true)
    const parsed = parseRemoteProbeOutput(lines, {
      machineId: 'runtime:env-123',
      nonce: VALID_NONCE,
      batchId: VALID_BATCH,
      targetIds: ['github', 'openai']
    })
    assert.equal(parsed.ok, false)
    if (!parsed.ok) {
      assert.equal(parsed.code, 'missing_tool')
    }
  }
})

test('P1-1, P2-3, P2-6 regressions: validates platform match, target completeness, and uses local receipt clock', () => {
  const skewedRemoteClock = 1_700_000_000_000 + 30 * 24 * 60 * 60 * 1000
  const localReceiptMs = 1_700_000_500_000
  const b64 = encodePayload({
    host: { hostname: 'remote-box', platform: 'linux', arch: 'x64' },
    checkedAt: skewedRemoteClock,
    targets: [
      {
        targetId: 'github',
        checkedAt: skewedRemoteClock,
        samples: [
          {
            attempt: 1,
            httpStatus: 200,
            resolvedFamily: 'IPv4',
            segments: { dnsMs: 5, tcpMs: 12, tlsMs: 22, ttfbMs: 31, totalMs: 70 },
            latencyMs: 70,
            errorCategory: null,
            errorCode: null
          }
        ]
      }
    ],
    egress: {
      providerId: 'cloudflare-trace',
      fallbackUsed: true,
      raw: 'ip=203.0.113.55\nloc=JP\ncolo=NRT\n',
      checkedAt: skewedRemoteClock
    }
  })

  // Simulate 40-column PTY wrapping in the middle of base64 payload + noisy shell prompt
  const wrapped = b64.match(/.{1,40}/g)!.join('\n')
  const rawLines = [
    'user@remote:~$ cd ~ && ...',
    `${REMOTE_MARKER_BEGIN_PREFIX}${VALID_NONCE}__${wrapped}${REMOTE_MARKER_END_PREFIX}${VALID_NONCE}__`,
    'logout'
  ]

  // Valid single-target parse stamps LOCAL receipt time (ignoring 30-day-ahead remote clock)
  const parsed = parseRemoteProbeOutput(rawLines, {
    machineId: 'runtime:env-123',
    nonce: VALID_NONCE,
    batchId: VALID_BATCH,
    targetIds: ['github'],
    expectedPlatform: 'linux',
    receivedAtMs: localReceiptMs
  })
  assert.equal(parsed.ok, true)
  if (parsed.ok) {
    assert.equal(parsed.hostIdentity.hostname, 'remote-box')
    assert.equal(parsed.hostIdentity.verifiedAt, localReceiptMs)
    assert.equal(parsed.remoteNetwork.checkedAt, localReceiptMs)
    assert.equal(parsed.results[0]?.checkedAt, localReceiptMs)
    assert.equal(parsed.egress?.checkedAt, localReceiptMs)
    assert.equal(parsed.egress?.ip, '203.0.113.55')
    assert.equal(parsed.egress?.region, 'JP')
    assert.equal(parsed.egress?.fallbackUsed, true)
  }

  // P1-1: Platform mismatch rejected (linux response for darwin host)
  const mismatch = parseRemoteProbeOutput(rawLines, {
    machineId: 'runtime:env-123',
    nonce: VALID_NONCE,
    batchId: VALID_BATCH,
    targetIds: ['github'],
    expectedPlatform: 'darwin',
    receivedAtMs: localReceiptMs
  })
  assert.equal(mismatch.ok, false)
  if (!mismatch.ok) {
    assert.equal(mismatch.code, 'invalid_output')
    assert.equal(mismatch.detail, 'host_platform_mismatch')
  }

  // P2-6: Partial target results rejected (1 returned out of 4 requested)
  const partial = parseRemoteProbeOutput(rawLines, {
    machineId: 'runtime:env-123',
    nonce: VALID_NONCE,
    batchId: VALID_BATCH,
    targetIds: ['github', 'openai', 'anthropic', 'gemini'],
    expectedPlatform: 'linux',
    receivedAtMs: localReceiptMs
  })
  assert.equal(partial.ok, false)
  if (!partial.ok) {
    assert.equal(partial.code, 'invalid_output')
    assert.equal(partial.detail, 'incomplete_target_results')
  }

  // Nonce mismatch rejected
  const badNonce = parseRemoteProbeOutput(rawLines, {
    machineId: 'runtime:env-123',
    nonce: 'fedcba9876543210fedcba98',
    batchId: VALID_BATCH,
    targetIds: ['github']
  })
  assert.equal(badNonce.ok, false)

  // Mixed HTTP status codes from remote samples are all preserved without loss
  const mixedB64 = encodePayload({
    targets: [
      {
        targetId: 'github',
        checkedAt: localReceiptMs,
        samples: [
          {
            attempt: 1,
            httpStatus: 200,
            resolvedFamily: 'IPv4',
            segments: { dnsMs: 4, tcpMs: 10, tlsMs: 20, ttfbMs: 20, totalMs: 54 },
            latencyMs: 54,
            errorCategory: null,
            errorCode: null
          },
          {
            attempt: 2,
            httpStatus: 403,
            resolvedFamily: 'IPv4',
            segments: { dnsMs: 4, tcpMs: 10, tlsMs: 20, ttfbMs: 26, totalMs: 60 },
            latencyMs: 60,
            errorCategory: null,
            errorCode: null
          },
          {
            attempt: 3,
            httpStatus: 503,
            resolvedFamily: 'IPv4',
            segments: { dnsMs: 4, tcpMs: 10, tlsMs: 20, ttfbMs: 32, totalMs: 66 },
            latencyMs: 66,
            errorCategory: null,
            errorCode: null
          }
        ]
      }
    ]
  })
  const mixedParsed = parseRemoteProbeOutput(
    [`${REMOTE_MARKER_BEGIN_PREFIX}${VALID_NONCE}__${mixedB64}${REMOTE_MARKER_END_PREFIX}${VALID_NONCE}__`],
    {
      machineId: 'runtime:env-123',
      nonce: VALID_NONCE,
      batchId: VALID_BATCH,
      targetIds: ['github'],
      expectedPlatform: 'linux',
      receivedAtMs: localReceiptMs
    }
  )
  assert.equal(mixedParsed.ok, true)
  if (mixedParsed.ok) {
    assert.equal(mixedParsed.results[0]?.successRate, 100)
    assert.equal(
      formatHttpStatusSummary(mixedParsed.results[0]!, 'en'),
      'HTTP 200 (×1), HTTP 403 (×1), HTTP 503 (×1)'
    )
  }
})

test('P1-1 regression: selects only local worktree (refuses ssh: second-hop and non-local executionHostId)', async () => {
  const usedWorktrees: string[] = []
  const closedHandles: string[] = []
  const validPayloadB64 = encodePayload()

  // Case A: ssh: worktree listed first, local worktree second -> MUST pick local worktree
  const adapterPickLocal = createOrcaRemoteProbeAdapter({
    orcaCliCommand: 'orca',
    generateNonce: () => VALID_NONCE,
    pollIntervalMs: 5,
    executor: async (_cmd, args) => {
      if (args[0] === 'worktree' && args[1] === 'list') {
        return {
          ok: true,
          stdout: JSON.stringify({
            ok: true,
            result: {
              worktrees: [
                { id: 'wt-ssh', hostId: 'ssh:other-box', isArchived: false },
                { id: 'wt-no-host', isArchived: false },
                { id: 'wt-archived-local', hostId: 'local', isArchived: true },
                {
                  id: 'wt-local',
                  hostId: 'local',
                  identity: { executionHostId: 'local' },
                  isArchived: false
                }
              ]
            }
          }),
          stderr: ''
        }
      }
      if (args[0] === 'terminal' && args[1] === 'create') {
        const wtIdx = args.indexOf('--worktree') + 1
        usedWorktrees.push(args[wtIdx] ?? '')
        return {
          ok: true,
          stdout: JSON.stringify({
            ok: true,
            result: { terminal: { handle: 'term_local', executionHostId: 'local' } }
          }),
          stderr: ''
        }
      }
      if (args[0] === 'terminal' && args[1] === 'read') {
        return {
          ok: true,
          stdout: JSON.stringify({
            ok: true,
            result: {
              terminal: {
                status: 'running',
                tail: [
                  `${REMOTE_MARKER_BEGIN_PREFIX}${VALID_NONCE}__${validPayloadB64}${REMOTE_MARKER_END_PREFIX}${VALID_NONCE}__`
                ],
                limited: false,
                nextCursor: '1'
              }
            }
          }),
          stderr: ''
        }
      }
      if (args[0] === 'terminal' && args[1] === 'close') {
        const hIdx = args.indexOf('--terminal') + 1
        closedHandles.push(args[hIdx] ?? '')
        return { ok: true, stdout: JSON.stringify({ ok: true }), stderr: '' }
      }
      return { ok: false, stdout: '', stderr: 'unexpected' }
    }
  })

  const okRes = await adapterPickLocal.runProbe({
    machine: PAIRED_MACHINE,
    targetIds: ['github'],
    samples: 2,
    timeoutMs: 3000,
    batchId: VALID_BATCH
  })
  assert.equal(okRes.ok, true)
  assert.deepEqual(usedWorktrees, ['id:wt-local'])
  assert.deepEqual(closedHandles, ['term_local'])

  // Case B: ONLY ssh: worktrees exist -> refuses without ever calling terminal create
  let createCalled = false
  const adapterRefuseSsh = createOrcaRemoteProbeAdapter({
    orcaCliCommand: 'orca',
    generateNonce: () => VALID_NONCE,
    executor: async (_cmd, args) => {
      if (args[0] === 'worktree' && args[1] === 'list') {
        return {
          ok: true,
          stdout: JSON.stringify({
            ok: true,
            result: {
              worktrees: [{ id: 'wt-ssh-only', hostId: 'ssh:other-box', isArchived: false }]
            }
          }),
          stderr: ''
        }
      }
      if (args[0] === 'terminal' && args[1] === 'create') {
        createCalled = true
      }
      return { ok: false, stdout: '', stderr: 'unexpected' }
    }
  })
  const refusedRes = await adapterRefuseSsh.runProbe({
    machine: PAIRED_MACHINE,
    targetIds: ['github'],
    samples: 2,
    timeoutMs: 3000,
    batchId: VALID_BATCH
  })
  assert.equal(createCalled, false)
  assert.equal(refusedRes.ok, false)
  if (!refusedRes.ok) {
    assert.equal(refusedRes.code, 'no_worktree')
    assert.equal(refusedRes.detail, 'only_non_local_worktrees_ssh_hop_refused')
  }

  // Case C: terminal create reports non-local executionHostId -> rejects AND closes it
  const badExecClosed: string[] = []
  const adapterBadExec = createOrcaRemoteProbeAdapter({
    orcaCliCommand: 'orca',
    generateNonce: () => VALID_NONCE,
    executor: async (_cmd, args) => {
      if (args[0] === 'worktree' && args[1] === 'list') {
        return {
          ok: true,
          stdout: JSON.stringify({
            ok: true,
            result: { worktrees: [{ id: 'wt-1', hostId: 'local', isArchived: false }] }
          }),
          stderr: ''
        }
      }
      if (args[0] === 'terminal' && args[1] === 'create') {
        return {
          ok: true,
          stdout: JSON.stringify({
            ok: true,
            result: { terminal: { handle: 'term_ssh_hop', executionHostId: 'ssh:other-box' } }
          }),
          stderr: ''
        }
      }
      if (args[0] === 'terminal' && args[1] === 'close') {
        badExecClosed.push(args[args.indexOf('--terminal') + 1] ?? '')
        return { ok: true, stdout: JSON.stringify({ ok: true }), stderr: '' }
      }
      return { ok: false, stdout: '', stderr: 'unexpected' }
    }
  })
  const badExecRes = await adapterBadExec.runProbe({
    machine: PAIRED_MACHINE,
    targetIds: ['github'],
    samples: 2,
    timeoutMs: 3000,
    batchId: VALID_BATCH
  })
  assert.equal(badExecRes.ok, false)
  if (!badExecRes.ok) {
    assert.equal(badExecRes.detail, 'non_local_execution_host')
  }
  assert.deepEqual(badExecClosed, ['term_ssh_hop'])
})

test('P1-3 regression: closes delayed terminals after create timeout/cancel, handles mid-read cancel, and reports failed closes', async () => {
  const uniqueTitle = `NetCheck Probe ${VALID_NONCE}`

  // 1. Create times out, delayed terminal appears on 2nd list sweep in visualLayouts -> closed!
  let listCalls = 0
  const closedAfterTimeout: string[] = []
  const adapterTimeoutDelayed = createOrcaRemoteProbeAdapter({
    orcaCliCommand: 'orca',
    generateNonce: () => VALID_NONCE,
    uncertainCreateSweepDelaysMs: [0, 10, 10],
    executor: async (_cmd, args) => {
      if (args[0] === 'worktree' && args[1] === 'list') {
        return {
          ok: true,
          stdout: JSON.stringify({
            ok: true,
            result: { worktrees: [{ id: 'wt-1', hostId: 'local', isArchived: false }] }
          }),
          stderr: ''
        }
      }
      if (args[0] === 'terminal' && args[1] === 'create') {
        assert.equal(args[args.indexOf('--title') + 1], uniqueTitle)
        return { ok: false, stdout: '', stderr: '', timedOut: true }
      }
      if (args[0] === 'terminal' && args[1] === 'list') {
        listCalls += 1
        if (listCalls === 1) {
          // Not created yet on first sweep (simulates delayed creation on server)
          return {
            ok: true,
            stdout: JSON.stringify({ ok: true, result: { terminals: [], visualLayouts: [] } }),
            stderr: ''
          }
        }
        return {
          ok: true,
          stdout: JSON.stringify({
            ok: true,
            result: {
              terminals: [
                {
                  handle: 'term_delayed_timeout',
                  tabId: 'tab-99',
                  title: 'zsh'
                }
              ],
              visualLayouts: [
                {
                  worktreeId: 'wt-1',
                  root: {
                    type: 'group',
                    tabs: [
                      {
                        tabId: 'tab-99',
                        title: uniqueTitle,
                        panes: {
                          type: 'terminal',
                          handle: 'term_delayed_timeout',
                          tabId: 'tab-99'
                        }
                      }
                    ]
                  }
                }
              ]
            }
          }),
          stderr: ''
        }
      }
      if (args[0] === 'terminal' && args[1] === 'close') {
        closedAfterTimeout.push(args[args.indexOf('--terminal') + 1] ?? '')
        return { ok: true, stdout: JSON.stringify({ ok: true }), stderr: '' }
      }
      return { ok: false, stdout: '', stderr: 'unexpected' }
    }
  })

  const timeoutDelayedOut = await adapterTimeoutDelayed.runProbe({
    machine: PAIRED_MACHINE,
    targetIds: ['github'],
    samples: 2,
    timeoutMs: 3000,
    batchId: VALID_BATCH
  })
  assert.equal(timeoutDelayedOut.ok, false)
  if (!timeoutDelayedOut.ok) assert.equal(timeoutDelayedOut.code, 'timeout')
  assert.equal(timeoutDelayedOut.cleanupWarning, undefined)
  assert.equal(listCalls, 2)
  assert.deepEqual(closedAfterTimeout, ['term_delayed_timeout'])

  // 2. Create aborted/cancelled mid-flight -> delayed sweep runs WITHOUT aborted signal and closes terminal!
  const acCreate = new AbortController()
  let cancelListCalls = 0
  const closedAfterCancel: string[] = []
  const adapterCancelDelayed = createOrcaRemoteProbeAdapter({
    orcaCliCommand: 'orca',
    generateNonce: () => VALID_NONCE,
    uncertainCreateSweepDelaysMs: [0, 10, 10],
    executor: async (_cmd, args, opts) => {
      if (args[0] === 'worktree' && args[1] === 'list') {
        return {
          ok: true,
          stdout: JSON.stringify({
            ok: true,
            result: { worktrees: [{ id: 'wt-1', hostId: 'local', isArchived: false }] }
          }),
          stderr: ''
        }
      }
      if (args[0] === 'terminal' && args[1] === 'create') {
        return await new Promise((resolve) => {
          opts.signal?.addEventListener(
            'abort',
            () => resolve({ ok: false, code: 'ABORT_ERR', stdout: '', stderr: '', aborted: true }),
            { once: true }
          )
          setTimeout(() => acCreate.abort(), 5)
        })
      }
      if (args[0] === 'terminal' && args[1] === 'list') {
        assert.equal(opts.signal, undefined, 'cleanup sweep must not receive aborted signal')
        cancelListCalls += 1
        return {
          ok: true,
          stdout: JSON.stringify({
            ok: true,
            result: {
              terminals:
                cancelListCalls >= 2 ? [{ handle: 'term_delayed_cancel', title: uniqueTitle }] : []
            }
          }),
          stderr: ''
        }
      }
      if (args[0] === 'terminal' && args[1] === 'close') {
        closedAfterCancel.push(args[args.indexOf('--terminal') + 1] ?? '')
        return { ok: true, stdout: JSON.stringify({ ok: true }), stderr: '' }
      }
      return { ok: false, stdout: '', stderr: 'unexpected' }
    }
  })

  const cancelDelayedOut = await adapterCancelDelayed.runProbe({
    machine: PAIRED_MACHINE,
    targetIds: ['github'],
    samples: 2,
    timeoutMs: 3000,
    batchId: VALID_BATCH,
    signal: acCreate.signal
  })
  assert.equal(cancelDelayedOut.ok, false)
  if (!cancelDelayedOut.ok) assert.equal(cancelDelayedOut.code, 'cancelled')
  assert.deepEqual(closedAfterCancel, ['term_delayed_cancel'])

  // 3. Failed close reports explicit cleanupWarning even when probe succeeded
  const validPayloadB64 = encodePayload()
  const adapterFailedClose = createOrcaRemoteProbeAdapter({
    orcaCliCommand: 'orca',
    generateNonce: () => VALID_NONCE,
    pollIntervalMs: 5,
    executor: async (_cmd, args) => {
      if (args[0] === 'worktree' && args[1] === 'list') {
        return {
          ok: true,
          stdout: JSON.stringify({
            ok: true,
            result: { worktrees: [{ id: 'wt-1', hostId: 'local', isArchived: false }] }
          }),
          stderr: ''
        }
      }
      if (args[0] === 'terminal' && args[1] === 'create') {
        return {
          ok: true,
          stdout: JSON.stringify({ ok: true, result: { terminal: { handle: 'term_stuck' } } }),
          stderr: ''
        }
      }
      if (args[0] === 'terminal' && args[1] === 'read') {
        return {
          ok: true,
          stdout: JSON.stringify({
            ok: true,
            result: {
              terminal: {
                status: 'running',
                tail: [
                  `${REMOTE_MARKER_BEGIN_PREFIX}${VALID_NONCE}__${validPayloadB64}${REMOTE_MARKER_END_PREFIX}${VALID_NONCE}__`
                ],
                limited: false,
                nextCursor: '1'
              }
            }
          }),
          stderr: ''
        }
      }
      if (args[0] === 'terminal' && args[1] === 'close') {
        return {
          ok: false,
          stdout: JSON.stringify({
            ok: false,
            error: { code: 'internal_error', message: 'tab locked' }
          }),
          stderr: ''
        }
      }
      return { ok: false, stdout: '', stderr: 'unexpected' }
    }
  })

  const failedCloseOut = await adapterFailedClose.runProbe({
    machine: PAIRED_MACHINE,
    targetIds: ['github'],
    samples: 2,
    timeoutMs: 3000,
    batchId: VALID_BATCH
  })
  assert.equal(failedCloseOut.ok, true)
  assert.equal(failedCloseOut.cleanupWarning?.terminalTitle, uniqueTitle)
  assert.equal(failedCloseOut.cleanupWarning?.detail, 'internal_error')

  // 4. Mid-read cancellation closes known terminal handle
  const acRead = new AbortController()
  const closedOnReadCancel: string[] = []
  const adapterReadCancel = createOrcaRemoteProbeAdapter({
    orcaCliCommand: 'orca',
    generateNonce: () => VALID_NONCE,
    pollIntervalMs: 50,
    executor: async (_cmd, args) => {
      if (args[0] === 'worktree' && args[1] === 'list') {
        return {
          ok: true,
          stdout: JSON.stringify({
            ok: true,
            result: { worktrees: [{ id: 'wt-1', hostId: 'local', isArchived: false }] }
          }),
          stderr: ''
        }
      }
      if (args[0] === 'terminal' && args[1] === 'create') {
        return {
          ok: true,
          stdout: JSON.stringify({
            ok: true,
            result: { terminal: { handle: 'term_read_cancel' } }
          }),
          stderr: ''
        }
      }
      if (args[0] === 'terminal' && args[1] === 'read') {
        setTimeout(() => acRead.abort(), 5)
        return {
          ok: true,
          stdout: JSON.stringify({
            ok: true,
            result: { terminal: { status: 'running', tail: [], limited: false, nextCursor: '0' } }
          }),
          stderr: ''
        }
      }
      if (args[0] === 'terminal' && args[1] === 'close') {
        closedOnReadCancel.push(args[args.indexOf('--terminal') + 1] ?? '')
        return { ok: true, stdout: JSON.stringify({ ok: true }), stderr: '' }
      }
      return { ok: false, stdout: '', stderr: 'unexpected' }
    }
  })

  const readCancelOut = await adapterReadCancel.runProbe({
    machine: PAIRED_MACHINE,
    targetIds: ['github'],
    samples: 2,
    timeoutMs: 3000,
    batchId: VALID_BATCH,
    signal: acRead.signal
  })
  assert.equal(readCancelOut.ok, false)
  if (!readCancelOut.ok) assert.equal(readCancelOut.code, 'cancelled')
  assert.deepEqual(closedOnReadCancel, ['term_read_cancel'])
})

test('P2-2 regression: Windows paired host is refused before running any CLI command', async () => {
  let cliCalled = false
  const adapter = createOrcaRemoteProbeAdapter({
    orcaCliCommand: 'orca',
    executor: async () => {
      cliCalled = true
      return { ok: true, stdout: '{}', stderr: '' }
    }
  })
  const winMachine: MachineInfo = { ...PAIRED_MACHINE, platform: 'win32' }
  const out = await adapter.runProbe({
    machine: winMachine,
    targetIds: ['github'],
    samples: 2,
    timeoutMs: 3000,
    batchId: VALID_BATCH
  })
  assert.equal(cliCalled, false)
  assert.equal(out.ok, false)
  if (!out.ok) {
    assert.equal(out.code, 'unsupported_host')
    assert.equal(out.detail, 'windows_remote_unsupported')
  }
})

test('P1-3 gap regression: uncertain create with 0 list matches still warns, and startup reconcile closes late self-created terminals without touching user terminals', async () => {
  const uniqueTitle = `NetCheck Probe ${VALID_NONCE}`
  let confirmedClosedCalled = false

  // 1. Create times out, all 3 list sweeps succeed with 0 matches -> MUST still warn (cannot rule out late creation!)
  const adapterUnconfirmed = createOrcaRemoteProbeAdapter({
    orcaCliCommand: 'orca',
    generateNonce: () => VALID_NONCE,
    uncertainCreateSweepDelaysMs: [0, 5, 5],
    executor: async (_cmd, args) => {
      if (args[0] === 'worktree' && args[1] === 'list') {
        return {
          ok: true,
          stdout: JSON.stringify({
            ok: true,
            result: { worktrees: [{ id: 'wt-1', hostId: 'local', isArchived: false }] }
          }),
          stderr: ''
        }
      }
      if (args[0] === 'terminal' && args[1] === 'create') {
        return { ok: false, stdout: '', stderr: '', timedOut: true }
      }
      if (args[0] === 'terminal' && args[1] === 'list') {
        return {
          ok: true,
          stdout: JSON.stringify({
            ok: true,
            result: {
              terminals: [{ handle: 'term_user_1', title: 'User Dev Server' }],
              visualLayouts: []
            }
          }),
          stderr: ''
        }
      }
      return { ok: false, stdout: '', stderr: 'unexpected' }
    }
  })

  const unconfirmedOut = await adapterUnconfirmed.runProbe({
    machine: PAIRED_MACHINE,
    targetIds: ['github'],
    samples: 2,
    timeoutMs: 3000,
    batchId: VALID_BATCH,
    onTerminalConfirmedClosed: () => {
      confirmedClosedCalled = true
    }
  })
  assert.equal(unconfirmedOut.ok, false)
  assert.equal(confirmedClosedCalled, false)
  assert.equal(unconfirmedOut.cleanupWarning?.terminalTitle, uniqueTitle)
  assert.equal(unconfirmedOut.cleanupWarning?.detail, 'uncertain_create_unconfirmed')

  // 2. Startup reconcile closes ONLY exact NetCheck Probe <nonce> handle, NEVER user terminals
  const closedOnReconcile: string[] = []
  let cliCalledForUserTitle = false
  const adapterReconcile = createOrcaRemoteProbeAdapter({
    orcaCliCommand: 'orca',
    executor: async (_cmd, args) => {
      if (args[0] === 'terminal' && args[1] === 'list') {
        cliCalledForUserTitle = true
        return {
          ok: true,
          stdout: JSON.stringify({
            ok: true,
            result: {
              terminals: [
                { handle: 'term_user_keep', tabId: 'tab-u', title: 'User Shell' },
                { handle: 'term_late_probe', tabId: 'tab-p', title: 'zsh' }
              ],
              visualLayouts: [
                {
                  worktreeId: 'wt-1',
                  root: {
                    type: 'group',
                    tabs: [
                      {
                        tabId: 'tab-u',
                        title: 'User Shell',
                        panes: { type: 'terminal', handle: 'term_user_keep', tabId: 'tab-u' }
                      },
                      {
                        tabId: 'tab-p',
                        title: uniqueTitle,
                        panes: { type: 'terminal', handle: 'term_late_probe', tabId: 'tab-p' }
                      }
                    ]
                  }
                }
              ]
            }
          }),
          stderr: ''
        }
      }
      if (args[0] === 'terminal' && args[1] === 'close') {
        closedOnReconcile.push(args[args.indexOf('--terminal') + 1] ?? '')
        return { ok: true, stdout: JSON.stringify({ ok: true }), stderr: '' }
      }
      return { ok: false, stdout: '', stderr: 'unexpected' }
    }
  })

  // Non-NetCheck user title MUST be rejected before any CLI call
  await adapterReconcile.reconcilePendingTerminal!({
    machineId: PAIRED_MACHINE.id,
    envId: 'env-123',
    worktreeSelector: 'id:wt-1',
    terminalTitle: 'User Shell',
    terminalHandle: 'term_user_keep',
    createdAt: Date.now()
  })
  assert.equal(cliCalledForUserTitle, false)
  assert.deepEqual(closedOnReconcile, [])

  // Valid NetCheck nonce title closes ONLY term_late_probe and leaves term_user_keep untouched
  const recOut = await adapterReconcile.reconcilePendingTerminal!({
    machineId: PAIRED_MACHINE.id,
    envId: 'env-123',
    worktreeSelector: 'id:wt-1',
    terminalTitle: uniqueTitle,
    terminalHandle: null,
    createdAt: Date.now()
  })
  assert.equal(recOut.confirmedClosed, true)
  assert.equal(recOut.warning, null)
  assert.deepEqual(closedOnReconcile, ['term_late_probe'])

  // Uncertain create with 0 list matches on reconcile MUST remain unconfirmed so warning persists
  const adapterStillMissing = createOrcaRemoteProbeAdapter({
    orcaCliCommand: 'orca',
    executor: async (_cmd, args) => {
      if (args[0] === 'terminal' && args[1] === 'list') {
        return {
          ok: true,
          stdout: JSON.stringify({ ok: true, result: { terminals: [], visualLayouts: [] } }),
          stderr: ''
        }
      }
      return { ok: false, stdout: '', stderr: 'unexpected' }
    }
  })
  const stillMissingOut = await adapterStillMissing.reconcilePendingTerminal!({
    machineId: PAIRED_MACHINE.id,
    envId: 'env-123',
    worktreeSelector: 'id:wt-1',
    terminalTitle: uniqueTitle,
    terminalHandle: null,
    createdAt: Date.now()
  })
  assert.equal(stillMissingOut.confirmedClosed, false)
  assert.equal(stillMissingOut.warning?.detail, 'uncertain_create_unconfirmed')
})

test('P3 regression: environment_not_found on close is NOT treated as closed, while terminal_not_found is', async () => {
  const validPayloadB64 = encodePayload()
  const runWithCloseError = async (error: { code: string; message: string }) => {
    let confirmedClosed = false
    let unconfirmedDetail: string | null = null
    const adapter = createOrcaRemoteProbeAdapter({
      orcaCliCommand: 'orca',
      generateNonce: () => VALID_NONCE,
      pollIntervalMs: 5,
      executor: async (_cmd, args) => {
        if (args[0] === 'worktree' && args[1] === 'list') {
          return {
            ok: true,
            stdout: JSON.stringify({
              ok: true,
              result: { worktrees: [{ id: 'wt-1', hostId: 'local', isArchived: false }] }
            }),
            stderr: ''
          }
        }
        if (args[0] === 'terminal' && args[1] === 'create') {
          return {
            ok: true,
            stdout: JSON.stringify({ ok: true, result: { terminal: { handle: 'term_1' } } }),
            stderr: ''
          }
        }
        if (args[0] === 'terminal' && args[1] === 'read') {
          return {
            ok: true,
            stdout: JSON.stringify({
              ok: true,
              result: {
                terminal: {
                  status: 'running',
                  tail: [
                    `${REMOTE_MARKER_BEGIN_PREFIX}${VALID_NONCE}__${validPayloadB64}${REMOTE_MARKER_END_PREFIX}${VALID_NONCE}__`
                  ],
                  limited: false,
                  nextCursor: '1'
                }
              }
            }),
            stderr: ''
          }
        }
        if (args[0] === 'terminal' && args[1] === 'close') {
          return { ok: false, stdout: JSON.stringify({ ok: false, error }), stderr: '' }
        }
        return { ok: false, stdout: '', stderr: 'unexpected' }
      }
    })
    const out = await adapter.runProbe({
      machine: PAIRED_MACHINE,
      targetIds: ['github'],
      samples: 2,
      timeoutMs: 3000,
      batchId: VALID_BATCH,
      onTerminalConfirmedClosed: () => {
        confirmedClosed = true
      },
      onTerminalUnconfirmed: (_t, detail) => {
        unconfirmedDetail = detail
      }
    })
    return { out, confirmedClosed, unconfirmedDetail }
  }

  // "Environment not found" MUST NOT count as closed
  const envNotFound = await runWithCloseError({
    code: 'environment_not_found',
    message: 'Environment not found'
  })
  assert.equal(envNotFound.confirmedClosed, false)
  assert.equal(envNotFound.unconfirmedDetail, 'environment_not_found')
  assert.equal(envNotFound.out.cleanupWarning?.detail, 'environment_not_found')

  // "terminal_not_found" DOES count as closed
  const termNotFound = await runWithCloseError({
    code: 'terminal_not_found',
    message: 'Terminal not found'
  })
  assert.equal(termNotFound.confirmedClosed, true)
  assert.equal(termNotFound.out.cleanupWarning, undefined)
})
