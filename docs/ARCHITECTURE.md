# Orca NetCheck Architecture (0.1.0)

This document records the core architecture, module boundaries, subprocess disclosures, and design decisions (ADRs) for the standalone **Orca NetCheck** community plugin (`id: "netcheck"`, version `0.1.0`).

## Module Layout & Responsibility Boundaries

```text
orca-plugin.json               Manifest v2 (trusted-worker, ui: "html", minimal capabilities)
src/
├── types/orca-sdk.d.ts        Strict ambient typings matching Orca Host API 1.10
├── shared/
│   ├── services.ts            Fixed 4-service public HTTPS allowlist (GitHub/OpenAI/Anthropic/Gemini)
│   ├── types.ts               Typed domain contracts (interfaces, machines, linked SSH, 5-part evidence, probes, egress)
│   └── protocol.ts            Panel <-> Worker request/event contract (`declare module 'orca'`)
├── i18n/
│   ├── locales.ts             Complete zh-CN / en UI, settings, error, evidence, and accessibility dictionaries
│   └── format.ts              Locale resolution (`auto` -> Orca locale), date-aware clock & batchId staleness
├── worker/
│   ├── network-interfaces.ts  Pure cross-platform `os.networkInterfaces()` analyzer (separates LAN/Tailscale/CGNAT)
│   ├── connection-path.ts     Pure `ConnectionEvidence` classifier (exact IP / full ts.net DNS match only)
│   ├── ssh-tunnel-evidence.ts Read-only local SSH tunnel socket & direct-LAN/Tailscale route correlation
│   ├── host-adapter.ts        Supported Orca SDK + read-only local CLI enrichment + 1-to-1 sshTargetId deduplication
│   ├── https-probe.ts         Unified-deadline Happy Eyeballs dual-stack `node:dns` + `node:net` + `node:tls` probe
│   ├── remote-probe-script.ts Fixed base64 remote Node probe generator, safe shell command builder, nonce/schema validator
│   ├── remote-probe-adapter.ts Decoupled Orca `--environment` temporary terminal runner with guaranteed `finally` cleanup
│   ├── egress.ts              Sequential IPinfo -> Cloudflare Trace (`ip` + `loc` only) egress lookup, 16 KB bounded read
│   ├── scheduler.ts           Concurrency cap (2), single-flight lock, cooldowns, 5-min budget, independent egress cancel
│   ├── monitor-service.ts     Shared init, 1-time egress migration, memory-only egress cache, remote opt-in guard
│   └── main.ts                Worker entrypoint (`export default activate`, `export deactivate`)
└── ui/
    ├── bridge.ts              Typed `window.orca` adapter (+ test bridge hook, 115 s probe timeout)
    ├── state.ts               Pure UI state preserving expansion, proof toggle, settings popover, and focused column
    ├── theme.ts               `auto` (Orca theme event + system) / `light` / `dark` + manual override isolation
    ├── icons.ts               Brand SVGs, gear/device glyphs, schematic drawings, HTML escaping
    ├── components/            Header (single settings gear popover), Toolbar, Comparison Table, Expanded Host Detail
    └── main.ts                Frame bootstrap, auto-egress on open, focus preservation, in-place cooldown ticks
```

## Architecture Decision Records (ADRs)

### ADR-1: Isolated HTML Frame (`ui: "html"`) & Single Topbar Settings Entry
- **Decision**: Use `ui: "html"` pointing to built `dist/panel.html`, bundled from `src/ui/main.ts` + `panel/styles.css`. Consolidate Language, Appearance, and Public Egress controls into a single topbar gear button + accessible popover (`Esc` closes and restores focus to the trigger). Preserve keyboard focus across redraws.
- **Theme Override Safety**: When the user manually selects Light or Dark inside the plugin (`data-theme-override="true"`), explicit surface palette tokens override Orca's host `--orca-*` tokens so Dark mode renders cleanly even inside a Light Orca Desktop host.

### ADR-2: Strict Non-Impersonation, 1-to-1 SSH Deduplication & 5-Part Evidence Boundaries
- **Deduplication**: `buildMachineCatalog` merges an SSH target into a paired runtime row **only** when `orcadDeployment.sshTargetId` (or `sshAccess.sshTargetId`) matches the SSH target ID unambiguously (referenced by exactly one environment). Never merges by display name or loopback IP. Linked SSH metadata is preserved in expanded details; standalone unlinked SSH targets remain separate rows.
- **5-Part Evidence**: Separately reports `orcaConfigured`, `activeSession` (always `unknown` / `verified: false` for remote hosts), `tailscalePeer` (exact IP or full `*.ts.net` DNSName only, distinct from Orca Relay), `sshAuth` (always `unknown` for SSH/tunnel hosts), and `probeSource`.

### ADR-3: Paired Remote Probing via Official Orca `--environment` Temporary Terminal
- **Opt-In Per Machine (macOS / Linux Only)**: Disabled by default for every paired host (`enabledRemoteProbeMachineIds: []`). Windows paired hosts are explicitly unsupported and refused. Enabled explicitly per machine with clear behavior disclosure; opting out mid-probe immediately aborts the active run and discards any in-flight results without writing them to memory or storage.
- **Local-Only Workspace & Safe Lifecycle**: Uses official platform-aware Orca CLI (`orca` / `orca-ide` / `orca.exe`) with `--environment <envId>`. Strictly selects only non-archived worktrees owned locally by the paired host (`hostId === 'local'`, refusing SSH second-hops). Never touches existing terminals; creates a dedicated temporary terminal with a unique nonce-bearing tab title (`--title "NetCheck Probe <nonce>"`, no `--focus`, no `--keep-open`), switches to user home (`cd ~`), runs a fixed base64-encoded Node script via `process.argv[1]` (zero untrusted string interpolation), probes only the 4 fixed HTTPS targets **timed locally on the remote host** (excluding Relay RTT), validates cryptographic `nonce`, `batchId`, host platform match, target completeness, and 64 KB output bound, stamps results with local receipt time (never trusting remote wall clocks), never stores raw terminal text or secrets, and closes the terminal (`--tab`) in `finally` — waiting inside `deactivate()` within Orca's 2 s budget, persisting unconfirmed self-created nonce titles for non-blocking background startup reconciliation and pre-probe per-host retry (strictly matching `^NetCheck Probe [0-9a-f]{24}$`, guarded against active in-flight probes, never touching user terminals, and matching only terminal-specific not-found errors), and binding UI cleanup warnings to unconfirmed pending records across batches and restarts until closure is confirmed. Verified remote host identity, LAN/Tailscale IP snapshots, and probe results are cached in `storage:own` while enabled and deleted immediately on opt-out.

### ADR-4: Direct Happy Eyeballs HTTPS Probing
- **Unified Deadline & Dual-Stack Racing**: Single attempt `AbortController` + timer governs DNS, TCP, TLS, and TTFB. When multiple address families are returned, starts the alternate family after 250 ms (Happy Eyeballs) and destroys losing sockets immediately so blackholed IPv6 does not stall working IPv4.

### ADR-5: Default-On Public Egress with Fixed IPinfo -> Cloudflare Sequential Fallback & Memory-Only Cache
- **Provider Order**: Queries `https://ipinfo.io/json` first; falls back sequentially to `https://www.cloudflare.com/cdn-cgi/trace` **only** on timeout, HTTP 429, error, or missing valid IP (never parallel, never a third provider, never on cancel/disable). Cloudflare Trace uses `ip` and `loc` only (never infers city from `colo` or mixes provider fields).
- **Privacy & Persistence**: Manifest default is `true` for fresh unset users; a stored `false` from Orca Settings is strictly respected and mirrored into an independent opt-out marker key (`netcheck.egressOptOut.v1`) in `storage:own` (a separate file from `settings.json`). Even when Orca's `PluginKvStore` returns `{}` for a corrupted or unreadable `settings.json`, the opt-out marker keeps egress disabled across restarts and panel reopens. The marker is cleared only when the user explicitly re-enables lookup and writes succeed; read or write exceptions fail closed conservatively. Auto-runs on panel open and refreshes on `Retest all`; enabled remote hosts query from their own host egress. Cached **strictly in memory** per machine for 30 minutes using local receipt time (never written to disk; legacy persisted egress keys are scrubbed on startup). Disabling cancels both local and in-flight remote egress lookups immediately and clears all memory caches.
