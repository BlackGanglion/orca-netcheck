import type { ResolvedLocale } from '../shared/types'

export const MESSAGES = {
  brand: ['网络诊断', 'Network diagnostics'],
  settingsBtn: ['设置', 'Settings'],
  settingsTitle: ['插件设置', 'Plugin settings'],
  egressSettingLabel: ['公网出口查询', 'Public egress lookup'],
  autoRefreshLabel: ['自动刷新', 'Auto-refresh'],
  autoRefreshOff: ['关闭', 'Off'],
  autoRefreshMin: ['每 {0} 分钟', 'Every {0} min'],
  autoRefreshNote: [
    '仅面板可见时按间隔执行全部复测，会对已启用的远端主机创建临时终端。',
    'Runs full retest only while this panel is visible; creates temporary terminals on enabled remote hosts.'
  ],
  egressEnabledState: ['已开启', 'On'],
  egressFallbackTag: ['（Cloudflare 降级）', ' (Cloudflare fallback)'],
  egressProvidersBrief: [
    '优先 IPinfo（ipinfo.io/json），仅在超时/限流/失败时降级到 Cloudflare Trace（仅取 ip 与 loc）；对方可见出口 IP，不发主机名或内网信息，仅内存缓存 30 分钟，可随时关闭。',
    'Queries IPinfo (ipinfo.io/json) first and falls back to Cloudflare Trace (ip & loc only) only on timeout, 429, or failure. Providers see only your egress IP (no hostname/LAN info). Kept in memory for 30 min; disable anytime.'
  ],
  language: ['语言', 'Language'],
  auto: ['自动', 'Auto'],
  zhLabel: ['简体中文', '简体中文'],
  enLabel: ['English', 'English'],
  appearance: ['外观', 'Appearance'],
  system: ['跟随系统', 'System'],
  light: ['亮色', 'Light'],
  dark: ['暗色', 'Dark'],
  title: ['设备网络对比', 'Compare devices'],
  tableAria: ['各设备访问公开服务的检测结果', 'Public service reachability by device'],
  deviceCol: ['设备', 'Device'],
  regionCol: ['出口地区', 'Egress'],
  servicesCol: ['服务', 'Services'],
  checkedAt: ['上次检测 {0}', 'Last checked {0}'],
  neverChecked: ['尚未检测', 'Not checked yet'],
  updatedJustNow: ['刚刚更新', 'Updated just now'],
  updatedMinutesAgo: ['{0} 分钟前更新', 'Updated {0}m ago'],
  updatedHoursAgo: ['{0} 小时前更新', 'Updated {0}h ago'],
  updatedDaysAgo: ['{0} 天前更新', 'Updated {0}d ago'],
  partialStaleSuffix: [' · 含旧结果', ' · Some stale'],
  allStaleSuffix: [' · 结果较旧', ' · Stale'],
  absoluteCheckedTip: ['上次全量复测：{0}', 'Last full check: {0}'],
  absoluteCheckedPartialTip: [
    '上次全量复测：{0}（部分设备或服务结果为更早采样）',
    'Last full check: {0} (some devices or services show earlier samples)'
  ],
  retestAll: ['全部复测', 'Retest all'],
  testing: ['检测中', 'Testing'],
  testingEllipsis: ['正在检测…', 'Testing…'],
  retestCooldown: ['冷却 {0}s', 'Wait {0}s'],
  refreshHosts: ['刷新列表', 'Refresh'],
  summaryInitial: [
    '点击“全部复测”从本机（及已显式启用的配对主机）发起直连 HTTPS 探测；未启用的配对机与 SSH 主机不会用本机结果冒充。',
    'Click "Retest all" to run direct HTTPS checks on this host and any explicitly enabled paired hosts. Unenabled or SSH hosts are never spoofed.'
  ],
  summaryTesting: [
    '正在从可检测设备分别访问公开 HTTPS 服务…',
    'Testing public HTTPS services from eligible devices…'
  ],
  summaryAllOk: [
    '所有已检测服务均已网络可达，最近一轮无网络层异常（不代表已获授权或业务可用）。',
    'All tested services are reachable over the network (does not verify auth or API availability).'
  ],
  summaryOneIssue: [
    '{0} 访问 {1} {2}。点击定位详情。',
    '{0} had {2} reaching {1}. Select to inspect details.'
  ],
  summaryMultiIssue: [
    '{0} 等 {1} 项服务出现异常（另有 {2} 台未启用或不支持远端探测）。点击定位。',
    '{0} and {1} other service checks had issues ({2} hosts unenabled or unsupported for remote probes). Select to inspect.'
  ],
  summaryStale: [
    '已检测结果均为旧数据，建议重新测试以刷新延迟。',
    'Tested results are stale. Run a new check to refresh timings.'
  ],
  summaryOfflineLocal: [
    '本机当前未检测到活跃非回环接口，请检查局域网或 VPN 连接。',
    'No active non-loopback interface detected. Check LAN or VPN status.'
  ],
  jumpAria: ['定位到异常设备与服务详情', 'Jump to affected device and service details'],
  pickServiceAria: ['关注 {0}', 'Compare {0}'],
  rowAria: ['{0} 的连接详情', 'Connection details for {0}'],
  staleTag: ['旧数据', 'Stale'],
  notConnectedTag: ['未连接', 'Not connected'],
  unsupportedTag: ['不支持', 'Unsupported'],
  notEnabledTag: ['未启用', 'Not enabled'],
  untestedTag: ['未检测', 'Not tested'],
  enableChecksBtn: ['启用探测', 'Enable checks'],
  retryChecksBtn: ['重试', 'Retry'],
  enableChecksHintWide: [
    '将在该设备建临时终端执行检测',
    'Creates a temporary terminal on this device to run checks'
  ],
  enableChecksHintNarrow: ['建临时终端执行检测', 'Uses temp terminal'],
  enableChecksTitle: [
    '仅为此配对主机持久开启远端探测并立即执行检测：将在该设备新建独立临时终端，完成后自动关闭',
    'Persistently enable remote checks for this paired host only and probe immediately: creates an isolated temporary terminal on this device and closes it when done'
  ],
  enablingChecksStatus: ['正在启用…', 'Enabling…'],
  probingRemoteWideStatus: [
    '正在该设备建临时终端执行检测…',
    'Running checks via temporary terminal…'
  ],
  probingRemoteNarrowStatus: ['探测中…', 'Checking…'],
  remoteEnableFailedInline: ['启用失败，请重试', 'Failed to enable'],
  remoteProbeFailedInline: ['探测失败，请重试', 'Check failed'],
  remoteRateLimitedInline: ['请 {0} 秒后重试', 'Retry in {0}s'],
  remoteConflictInline: ['已有探测进行中，请稍后重试', 'Another check is running; retry'],
  uncheckedTag: ['未查询', 'Not checked'],
  egressOffTag: ['已关闭', 'Off'],
  egressLoadingTag: ['查询中…', 'Looking up…'],
  egressFailedTag: ['查询失败', 'Lookup failed'],
  reachable: ['网络可达', 'Network reachable'],
  authReachable: ['已响应 ({0})', 'Responded ({0})'],
  accessRefused: ['访问被拒 ({0})', 'Refused ({0})'],
  httpErrorLabel: ['HTTP 错误 ({0})', 'HTTP error ({0})'],
  degraded: ['部分失败', 'partial failures'],
  degradedShort: ['部分失败', 'Partial fail'],
  unreachable: ['不可达', 'unreachable'],
  unknown: ['未知', 'Unknown'],
  connShortLocal: ['本机', 'Local'],
  connShortRelay: ['Orca Relay', 'Orca Relay'],
  connShortSsh: ['SSH', 'SSH'],
  connShortSshLan: ['SSH · 局域网', 'SSH · LAN'],
  connShortSshTailscale: ['SSH · Tailscale', 'SSH · Tailscale'],
  connShortLan: ['局域网', 'LAN'],
  connShortTailscale: ['Tailscale', 'Tailscale'],
  connShortVpn: ['VPN', 'VPN'],
  connShortDirect: ['直连', 'Direct'],
  detailAllOk: ['{0} 能连上全部 4 个服务', '{0} can reach all 4 services'],
  detailAllOkStale: [
    '{0} 上次检测能连上全部 4 个服务（结果较旧）',
    '{0} reached all 4 services in the last check (older result)'
  ],
  detailSomeFailOne: ['{0} 个服务有响应，{1} {2}', '{0} services responded; {1} {2}'],
  detailSomeFailMulti: ['{0} 个服务有响应，{1} 出现网络异常', '{0} services responded; {1} had network issues'],
  detailAllFail: ['{0} 无法连上这 4 个服务', '{0} could not reach any of the 4 services'],
  detailNotConnected: ['当前未连接到 {0}', 'Not connected to {0}'],
  detailNotEnabled: ['{0} 尚未启用探测', 'Checks are not enabled for {0}'],
  detailUnsupported: ['{0} 暂不支持远端探测', 'Remote checks are not supported on {0}'],
  detailUntested: ['{0} 尚未执行检测', 'No checks run on {0} yet'],
  detailChecking: ['正在检测 {0}…', 'Checking {0}…'],
  detailProbeFailed: ['{0} 本次检测未完成', 'Check did not complete on {0}'],
  detailSubAllOk: [
    '由{0}发起直连网络检测；仅代表网络连通，不代表已获授权或服务正常。',
    'Direct network check from {0}; confirms network reachability only, not auth or service health.'
  ],
  detailSubStale: [
    '上次采样于 {0}，点击“重新检测”可刷新耗时。',
    'Last sampled at {0}. Click "Retest" to refresh timings.'
  ],
  detailSubFail: [
    '由{0}直连检测（未走代理）；如平时依赖代理访问属正常，否则请检查网络、DNS 或防火墙。',
    'Direct check from {0} (proxy not used). Expected if you normally use a proxy; otherwise check network, DNS, or firewall.'
  ],
  detailSubPreEnable: [
    '启用后将在该设备新建独立临时终端执行检测（完成后自动关闭），开启出口查询时会从该机查询公网出口；结果缓存在本地存储，停用即可清除。',
    'Enabling creates a temporary terminal on this device to run checks (closed when done) and checks its egress if enabled; results are stored locally and cleared when disabled.'
  ],
  detailSubNotConnected: [
    '当前未建立到该设备的连接，请先恢复连接后再检测。',
    'No active connection to this device. Reconnect before running checks.'
  ],
  detailSubWinUnsupported: [
    '暂不支持对 Windows 配对设备执行远端检测，不会用本机结果替代。',
    'Remote checks on Windows paired devices are not supported yet; local results are never substituted.'
  ],
  detailSubSshUnsupported: [
    '仅 SSH 主机未配对运行环境，不会另行连 SSH 或向已有终端发送命令。',
    'SSH-only hosts have no paired runtime; NetCheck never opens separate SSH or writes to existing terminals.'
  ],
  detailSubUntestedLocal: [
    '点击“重新检测”从本机发起四项直连网络检测。',
    'Click "Retest" to run direct network checks from this machine.'
  ],
  detailSubUntestedRemote: [
    '点击“重新检测”在该设备临时终端执行四项网络检测。',
    'Click "Retest" to run the 4 network checks via a temporary terminal on this device.'
  ],
  detailSubProbeFailed: [
    '{0}。请检查设备连接或工作区后重试。',
    '{0}. Check device connectivity or workspace and retry.'
  ],
  detailConnModeLabel: ['连接方式', 'Connection'],
  detailOriginLabel: ['检测发起', 'Checked from'],
  detailOriginLocal: ['本机', 'this machine'],
  detailOriginRemote: ['{0} 本机', '{0}'],
  detailRetestBtn: ['重新检测', 'Retest'],
  detailDisableBtn: ['停用并清除结果', 'Disable & clear'],
  techDetailsSummary: ['技术详情', 'Technical details'],
  techServicesHeading: ['服务检测明细', 'Service check details'],
  techConnHeading: ['连接与网络信息', 'Connection & network details'],
  techConfiguredLabel: ['配置方式', 'Configured'],
  techObservedLabel: ['实测路径', 'Observed'],
  techSshAuthLabel: ['SSH 认证', 'SSH auth'],
  techOriginLabel: ['检测来源', 'Check source'],
  techHostLabel: ['核验主机', 'Verified host'],
  techIpsLabel: ['内网与 Tailscale IP', 'LAN & Tailscale IPs'],
  techEgressLabel: ['公网出口', 'Public egress'],
  techRespLine: ['网络响应 {0}/{1}（{2}%）', 'Network responses {0}/{1} ({2}%)'],
  techLatencyStats: ['平均 {0} ms（{1}–{2} ms）', 'Avg {0} ms ({1}–{2} ms)'],
  techHttpCodesLabel: ['HTTP 状态码', 'HTTP status'],
  techSamplesLabel: ['逐次采样', 'Samples'],
  techSegmentsInline: [
    '分段（{4}）：DNS {0} ms · TCP {1} ms · TLS {2} ms · TTFB {3} ms',
    'Segments ({4}): DNS {0} ms · TCP {1} ms · TLS {2} ms · TTFB {3} ms'
  ],
  techServicesNote: [
    '直连探测未使用系统代理；HTTP 状态码仅说明服务端返回了响应，不代表账户授权或服务可用，亦不推断具体原因。',
    'Direct socket checks do not use the system proxy. HTTP status codes confirm only that the server replied; they do not imply authorization or service health, and causes are not inferred.'
  ],
  techConfiguredSshTunnel: ['SSH 隧道（本地转发 {0}）', 'SSH tunnel (local forward {0})'],
  techConfiguredSshTunnelNoAddr: ['SSH 隧道（本地转发）', 'SSH tunnel (local forward)'],
  techObservedLocal: ['本机直连运行', 'Running directly on this machine'],
  techObservedNotConnected: ['未连接', 'Not connected'],
  techObservedSshLan: [
    '已关联活跃 SSH 连接（{0} → {1}:{2}），经本机直连局域网接口 {3}',
    'Active SSH socket ({0} → {1}:{2}) over direct local LAN interface {3}'
  ],
  techObservedSshTsUdp: [
    '已关联活跃 SSH 连接（{0} → {1}:{2}），经 Tailscale 直连 UDP',
    'Active SSH socket ({0} → {1}:{2}) via Tailscale direct UDP'
  ],
  techObservedSshTsDerp: [
    '已关联活跃 SSH 连接（{0} → {1}:{2}），经 Tailscale DERP 中继（{3}，与 Orca Relay 独立）',
    'Active SSH socket ({0} → {1}:{2}) via Tailscale DERP relay ({3}; separate from Orca Relay)'
  ],
  techObservedSshTsOther: [
    '已关联活跃 SSH 连接（{0} → {1}:{2}），已匹配 Tailscale 对端',
    'Active SSH socket ({0} → {1}:{2}) matched to Tailscale peer'
  ],
  techObservedUnverified: [
    '未确认（无法可靠关联活跃连接，不凭配置或地址推断）',
    'Unverified (could not reliably correlate an active socket; not inferred from config or IP)'
  ],
  techObservedUnverifiedRoute: [
    '未确认（活跃 SSH 对端 {0} 未经本机直连局域网接口，不归类为局域网）',
    'Unverified (active SSH peer {0} does not use a direct local LAN route)'
  ],
  techObservedUnverifiedCgnat: [
    '未确认（活跃 SSH 对端 {0} 属于 100.64/10 网段但未匹配到 Tailscale 对端）',
    'Unverified (active SSH peer {0} is in 100.64/10 without a confirmed Tailscale peer match)'
  ],
  techSshAuthUnverified: [
    '未确认（不凭网络路径或 IP 推断）',
    'Unverified (never inferred from network path or IP)'
  ],
  techOriginLocal: ['本机直连 HTTPS 探测（未使用系统代理）', 'Direct HTTPS checks from this machine (no proxy)'],
  techOriginPairedRemote: [
    '目标设备独立临时终端实测（目标机本地计时，不含中转往返）',
    'Isolated temporary terminal on target device (timed locally on target, excluding relay RTT)'
  ],
  techOriginPairedOff: ['未启用', 'Not enabled'],
  techOriginUnsupported: ['不支持', 'Unsupported'],
  techOriginNotConnected: ['未连接', 'Not connected'],
  techRemotePrivacyNote: [
    '远端检测在目标设备的本地工作区新建独立临时终端并在完成后自动关闭（如未能确认关闭会明确告警）；检测结果与主机 IP 仅保存在插件本地存储中，公网出口仅内存缓存 30 分钟，停用后立即清除，不保存终端原文或密钥。',
    'Remote checks run in a dedicated temporary terminal in a local workspace on the target device and close it on exit (with a warning if closure cannot be confirmed). Results and host IPs are stored locally in plugin storage; public egress stays memory-only for 30 min; disabling clears stored results immediately and raw terminal output/secrets are never saved.'
  ],
  techEgressPrivacyNote: [
    '公网出口优先查询 IPinfo，仅在超时或失败时降级到 Cloudflare Trace；服务商仅可见出口 IP，不发送主机名或内网信息，仅内存缓存 30 分钟，可随时关闭并清除。',
    'Public egress queries IPinfo first and falls back to Cloudflare Trace only on timeout or failure. Providers see only the egress IP (no hostname or LAN info), cached in memory for 30 min, and can be turned off anytime.'
  ],
  sampleTime: ['采样时间 {0}', 'Sampled at {0}'],
  staleSampleNotice: [
    '结果已过期，显示上次采样 {0}。',
    'Result is stale. Showing previous sample from {0}.'
  ],
  previousSampleTime: ['上次采样 {0}', 'Previous sample at {0}'],
  proofSummary: ['查看连接证据与分段耗时', 'Connection evidence & timings'],
  proofSummaryUntested: ['查看连接证据与探测设置', 'Connection evidence & probe settings'],
  evidenceHeading: ['连接与证据边界', 'Connection & evidence boundaries'],
  serviceHeading: ['服务探测详情', 'Service probe details'],
  labelOrcaConfigured: ['Orca 配置路径', 'Orca configured path'],
  labelLinkedSsh: ['关联底层 SSH 目标', 'Linked SSH target'],
  labelActiveSession: ['实际会话路径', 'Active session path'],
  labelTailscalePeer: ['Tailscale 设备间路径', 'Tailscale peer path'],
  labelSshAuth: ['SSH 认证方式', 'SSH authentication'],
  labelProbeSource: ['探测来源', 'Probe source'],
  labelRemoteIdentity: ['远端主机身份核验', 'Verified remote host'],
  labelLocalIps: ['本机内网 / Tailscale / CGNAT IP', 'Local LAN / Tailscale / CGNAT IP'],
  labelRemoteIps: ['远端内网 / Tailscale / CGNAT IP', 'Remote LAN / Tailscale / CGNAT IP'],
  labelEgress: ['公网出口', 'Public egress'],
  noDeviceIp: [
    '尚未获取远端设备侧内网/Tailscale IP。',
    'Remote LAN and Tailscale IPs have not been collected yet.'
  ],
  remoteOptInHeading: ['配对远端探测（默认关闭）', 'Paired remote probing (off by default)'],
  remoteOptInEnabledHeading: ['配对远端探测（已启用）', 'Paired remote probing (enabled)'],
  remoteOptInEnableBtn: ['启用此主机远端探测', 'Enable remote probe'],
  remoteOptInDisableBtn: ['关闭并清除结果', 'Disable & clear'],
  remoteProbeNowBtn: ['探测此主机', 'Probe this host'],
  remoteOptInDisclosure: [
    '启用后仅在手动探测时经 Orca --environment 在目标配对机的本地工作区（拒绝 SSH 二跳）新建独立临时终端（切至用户目录、不占用已有终端、仅支持 macOS/Linux，退出时含超时/取消补扫关闭；若未能确认关闭将明确告警）。仅测固定四项公开 HTTPS（远端本地计时，不含 Relay 往返）及在出口查询开启时读取该机自身公网出口；该机的核验主机名、内网 IP 与探测结果将缓存在本插件存储中（公网出口仅内存缓存），关闭即清除，不保存终端原文或密钥。',
    'When enabled, manual probes open a dedicated temporary terminal in a local workspace on this paired host via Orca --environment (SSH second-hops refused; macOS/Linux only; in user home, never reusing existing terminals, closed on exit including timeout/cancel fallback sweep with an explicit warning if closure cannot be confirmed). Runs only the 4 fixed HTTPS checks timed locally on the remote host (excluding Relay RTT) plus remote egress if egress lookup is on. Verified hostname, LAN/Tailscale IPs, and probe results are cached in plugin storage (egress stays memory-only) and cleared on disable; raw terminal output and secrets are never stored.'
  ],
  egressDisabledHint: [
    '已关闭公网出口查询（不会向第三方发送请求）。可随时重新开启。',
    'Public egress lookup is off (no third-party requests). You can re-enable it anytime.'
  ],
  egressEnableBtn: ['开启公网出口查询', 'Enable egress lookup'],
  egressDisableBtn: ['关闭并清除结果', 'Disable & clear'],
  egressDisableInlineBtn: ['关闭出口查询', 'Disable egress'],
  egressQueryBtn: ['刷新出口', 'Refresh egress'],
  egressProviderLabel: ['服务商', 'Provider'],
  egressDisclosure: [
    '使用第三方只读服务 {0}（{1}）查询出口 IP、近似地区与运营商（反映网络出口节点而非物理位置）；服务商仅可见出口 IP，不额外发送主机名或内网信息；可在此处或插件设置中随时关闭并清除缓存。',
    'Uses third-party read-only service {0} ({1}) to look up egress IP, approximate region, and ISP (network egress node, not physical location). The provider sees only your egress IP (no hostname or LAN info sent). Disable here or in plugin settings anytime to clear cached data.'
  ],
  egressRemoteDisabledHint: [
    '公网出口查询已关闭；远端亦不请求第三方服务。',
    'Public egress lookup is off; remote hosts do not query third-party services.'
  ],
  egressRemoteUntestedHint: [
    '启用并执行此配对主机远端探测后，将从该主机自身出口查询（绝不用本机出口冒充）。',
    'Enable and probe this paired host to query its own public egress (local egress is never substituted).'
  ],
  egressRemoteBlocked: [
    '不支持从此主机查询公网出口，绝不用本机出口冒充。',
    'Public egress lookup is unavailable on this host. Local egress is never substituted.'
  ],
  egressIspUnknown: ['运营商未提供', 'ISP unavailable'],
  egressRegionUnknown: ['地区未提供', 'Region unavailable'],
  probeMissingLocal: [
    '本机尚未执行该服务检测，点击“全部复测”开始直连采样。',
    'Not probed yet on this host. Click "Retest all" to start direct sampling.'
  ],
  probeMissingRemoteEnabled: [
    '已启用此配对主机远端探测，但尚未采样。点击“探测此主机”或“全部复测”开始在远端执行。',
    'Remote probing is enabled for this paired host, but no sample exists yet. Click "Probe this host" or "Retest all".'
  ],
  probeRemoteOptInReason: [
    '此配对主机默认关闭远端探测（不会用本机结果冒充）。可点击列表中的“启用探测”或展开下方详情按需开启（将在该设备建临时终端执行检测）。',
    'Remote probing is off by default for this paired host (local results are never substituted). Click "Enable checks" in the list or expand below to opt in (runs via a temporary terminal on that device).'
  ],
  probeNotConnectedReason: [
    'Orca 当前未建立到该主机的连接（不代表主机已关机），无法发起探测。',
    'Orca has no open connection to this host (does not confirm the host is down). Probes cannot run.'
  ],
  probeRemoteRuntimeReason: [
    'NetCheck 无法从此端在该配对主机上发起探测，绝不使用本机结果冒充。',
    'NetCheck cannot run probes on this paired host from here, and never substitutes local results.'
  ],
  probeWindowsUnsupportedReason: [
    '暂不支持对 Windows 配对主机执行远端探测（受限于命令行长度与 Shell 兼容性），绝不使用本机结果冒充。',
    'Remote probing on Windows paired hosts is not supported yet (command length and shell compatibility limits). Local results are never substituted.'
  ],
  probeSshReason: [
    'SSH 仅配置主机不具备 Orca 整机配对通道；本插件不另配 SSH 亦不向已有终端注入命令，因此标明未检测。',
    'SSH-only targets have no paired Orca runtime; this plugin never configures separate SSH or injects into existing terminals.'
  ],
  worksHeadline: ['{0} 到 {1} 网络可达。', '{0} can reach {1} over the network.'],
  staleHeadline: [
    '上次采样时，{0} 到 {1} 网络可达（结果已过期）。',
    '{0} reached {1} over the network in an earlier sample (stale).'
  ],
  httpStatusCaveatLine: [
    '收到 HTTPS 响应：{0} · 仅表示网络与 TLS 可达，不代表已获授权或服务正常（直连探测，未使用系统代理）。',
    'HTTPS response: {0} · Confirms network and TLS reachability only; does not imply authorization or service health (direct socket probe, proxy not used).'
  ],
  degradedHttpStatusLine: [
    '已到达样本的 HTTPS 响应：{0} · 仅表示对应样本网络与 TLS 可达，不代表已获授权或服务正常。',
    'HTTPS responses from reachable samples: {0} · Confirms network and TLS reachability on those samples only; does not imply authorization or service health.'
  ],
  degradedHeadline: ['{0} 访问 {1} 存在部分网络失败。', '{0} had partial network failures reaching {1}.'],
  failedHeadline: ['{0} 直连访问 {1} 网络不可达（{2}）。', '{0} could not reach {1} over the network ({2}).'],
  notConnectedHeadline: [
    'Orca 当前未连接到 {0}，未执行探测。',
    'Orca is not connected to {0}. Services were not tested.'
  ],
  untestedHeadline: ['没有来自 {0} 的真实探测结果。', 'No real probe results from {0}.'],
  remoteErrorHeadline: [
    '{0} 远端探测未完成（{1}）。',
    'Remote probe on {0} did not complete ({1}).'
  ],
  authNote: [
    '收到 HTTP {0} 说明网络与 TLS 已通，账户或 API 密钥权限需另行验证（直连探测，未使用系统代理）。',
    'HTTP {0} confirms network and TLS reachability. Account or API key permissions were not tested (direct socket probe, proxy not used).'
  ],
  refusedNote: [
    '收到 HTTP {0} 说明网络层已到达服务端，但请求被拒绝（可能是密钥权限、地区限制或风控；直连探测，未使用系统代理）。',
    'HTTP {0} confirms network reachability, but access was refused (could be auth, regional block, or rate limit; direct socket probe, proxy not used).'
  ],
  httpErrorNote: [
    '服务端已返回 HTTP {0}，属于远端服务状态异常或限流，并非本地网络完全断开（直连探测，未使用系统代理）。',
    'Server responded with HTTP {0}, indicating an upstream HTTP error or throttle rather than total network loss (direct socket probe, proxy not used).'
  ],
  okNote: [
    '收到有效 HTTPS 响应仅说明网络与 TLS 可达，不代表账户已获授权或 API 业务正常（直连分段采样均值，未使用系统代理）。',
    'A valid HTTPS response confirms network and TLS reachability only; it does not imply account authorization or API availability (direct socket segments, proxy not used).'
  ],
  degradedNote: [
    '重复采样中部分请求在网络层失败，建议关注链路丢包、DNS 或网络稳定性（直连探测，未使用系统代理）。',
    'Some repeated samples failed at the network layer. Check packet loss, DNS, or link stability (direct socket probe, proxy not used).'
  ],
  failNote: [
    '直连探测未在超时内完成（未使用系统代理）。如日常通过代理访问该服务，直连失败属于预期；否则请检查网络、DNS、防火墙或证书链。',
    'Direct socket probe did not complete (system proxy not used). If you normally access this service via a proxy, direct failure is expected; otherwise check network, DNS, firewall, or certificates.'
  ],
  segmentsLine: [
    '直连分段均值（{4}）· DNS {0} ms · TCP {1} ms · TLS {2} ms · TTFB {3} ms',
    'Direct avg ({4}) · DNS {0} ms · TCP {1} ms · TLS {2} ms · TTFB {3} ms'
  ],
  statsLine: [
    '采样 {0}/{1} 网络可达（{2}%）· 波动范围 {3} ms（{4}–{5} ms）',
    'Samples {0}/{1} network-reachable ({2}%) · Range {3} ms ({4}–{5} ms)'
  ],
  noSegmentsLine: [
    '未收到首字节，无法计算完整分段耗时。',
    'No first byte received; full timing breakdown unavailable.'
  ],
  legendWide: [
    '网络可达 · 收到有效 HTTPS 响应的首字节均值（仅测网络层，不代表 API 已授权或可用；目标机本地计时，未使用系统代理）',
    'Network reachable · Direct-socket average TTFB on valid HTTPS response (network only; does not imply API auth or availability)'
  ],
  legendWideHint: [
    '点击服务列标题聚焦该列，点击设备行展开 HTTP 状态码、连接证据、远端开关与分段耗时。',
    'Select a service column to focus it, or a device row for HTTP status codes, evidence, remote opt-in, and timings.'
  ],
  legendNarrowSymbols: [
    '✓ 网络可达　! 网络异常　◷ 旧数据　– 未检测　⊘ 不支持　× 未连接',
    '✓ Reachable　! Net issue　◷ Stale　– Not tested　⊘ Unsupported　× Not connected'
  ],
  legendNarrowHint: [
    '点按设备行查看四项耗时、HTTP 状态码、采样时间与连接证据。',
    'Tap a device row for timings, HTTP status codes, sample time, and evidence.'
  ],
  footerNote: [
    '仅做网络诊断（不含 CPU/内存/磁盘）· HTTPS 探测为目标机直连（未使用系统代理），绝不用本机结果冒充远端；配对远端需按机显式启用，公网出口默认开启且可随时关闭。',
    'Network diagnostics only (no CPU/memory/disk) · HTTPS probes run directly on each target host (proxy not used) and never spoof remote hosts; paired remote probing is opt-in per host; public egress lookup is on by default and can be turned off anytime.'
  ],
  pathLocal: ['本机', 'Local'],
  pathOrcaRelay: ['Orca Relay（配置）', 'Orca Relay (configured)'],
  pathLanDirect: ['局域网直连（配置）', 'LAN direct (configured)'],
  pathTailscaleDirect: ['Tailscale 地址（配置）', 'Tailscale IP (configured)'],
  pathCgnatVpn: ['100.64/10 CGNAT/VPN（配置）', '100.64/10 CGNAT/VPN (configured)'],
  pathSshTunnel: ['SSH 隧道（本地回环转发）', 'SSH tunnel (loopback forward)'],
  pathSshTarget: ['仅 SSH 主机配置', 'SSH host config only'],
  pathPublicDirect: ['公网端点（配置）', 'Public endpoint (configured)'],
  pathCustomHost: ['自定义端点（配置）', 'Custom endpoint (configured)'],
  pathUnknown: ['配置未知', 'Unknown config'],
  sessionLocal: ['本机进程直接运行', 'Local process directly'],
  sessionNotConnected: ['未连接（Orca 当前无活跃连接）', 'Not connected (no open Orca connection)'],
  sessionUnknown: [
    '未知（Host API 1.10 未暴露实时传输/Relay 证据）',
    'Unknown (Host API 1.10 exposes no live transport/relay telemetry)'
  ],
  tsLocalActive: ['本机 Tailscale 在线（{0}）', 'Local Tailscale active ({0})'],
  tsDirectUdp: [
    '设备间 UDP 直连（{0}，仅代表 Tailscale 对端，不等同于 Orca 实时链路）',
    'Peer direct UDP ({0}; Tailscale peer path only, not proof of Orca live transport)'
  ],
  tsDerpRelay: [
    '设备间经 Tailscale DERP 中继（{0}，与 Orca Relay 独立）',
    'Peer via Tailscale DERP ({0}; distinct from Orca Relay)'
  ],
  tsPeerInactive: ['已匹配对端但当前无活跃隧道（{0}）', 'Matched peer with no active tunnel ({0})'],
  tsNotMatched: [
    '未匹配到 Tailscale 对端（仅按精确 IP 或完整 ts.net 域名匹配）',
    'No matching Tailscale peer (exact IP or full ts.net DNS match only)'
  ],
  tsDisabled: [
    '已在设置中关闭本机 Tailscale 状态读取',
    'Local Tailscale status reading disabled in settings'
  ],
  tsUnavailable: [
    '未获取到 tailscale status（不可用或未安装）',
    'tailscale status unavailable or not installed'
  ],
  sshAuthNa: ['不适用（非 SSH 主机）', 'Not applicable (non-SSH host)'],
  sshAuthUnknown: [
    '未知（不暴露握手/认证回执，严禁按 IP 推断）',
    'Unknown (no handshake receipt exposed; never inferred from IP)'
  ],
  probeSourceLocal: [
    '本机桌面插件 Worker 直连 HTTPS 探测（未使用系统代理）',
    'Direct HTTPS probe from local plugin Worker (system proxy not used)'
  ],
  probeSourcePairedRemote: [
    '配对主机独立临时终端实测（远端本机计时，不含 Relay 往返，未使用系统代理）',
    'Dedicated temporary terminal on paired host (timed on remote host, excluding Relay RTT, proxy not used)'
  ],
  probeSourcePairedOptInOff: [
    '未启用 · 可按需开启经 Orca 配对的只读远端探测',
    'Not enabled · Opt in per host to probe over Orca pairing'
  ],
  probeSourceRemoteRuntime: [
    '不可用 · NetCheck 无法从此端在该配对主机上运行探测',
    'Unavailable · NetCheck cannot run probes on this paired host from here'
  ],
  probeSourceWindowsUnsupported: [
    '不可用 · 暂不支持对 Windows 配对主机执行远端探测',
    'Unavailable · Remote probing on Windows paired hosts is not supported yet'
  ],
  probeSourceSsh: [
    '不可用 · 仅 SSH 配置主机无 Orca 配对通道',
    'Unavailable · SSH-only host has no paired Orca runtime'
  ],
  probeSourceNotConnected: [
    '不可用 · Orca 当前未连接到该主机',
    'Unavailable · Orca is not connected to this host'
  ],
  remoteErrNotEnabled: ['未启用该主机远端探测', 'Remote probing not enabled for this host'],
  remoteErrUnsupported: ['该主机不支持配对远端探测', 'Host does not support paired remote probing'],
  remoteErrDisconnected: ['配对主机断线或不可达', 'Paired host disconnected or unreachable'],
  remoteErrPermission: [
    '权限不足，Orca 拒绝创建或读取临时终端',
    'Permission denied creating or reading temporary terminal'
  ],
  remoteErrNoWorktree: [
    '目标配对主机暂无可用的本地工作区来承载临时终端（已拒绝非本地 / SSH 二跳工作区）',
    'No eligible local workspace on the paired host for a temporary terminal (non-local / SSH-hop workspaces refused)'
  ],
  remoteErrMissingTool: [
    '远端主机缺少 Node.js 运行时，无法执行固定探测脚本',
    'Remote host lacks Node.js runtime required for probe'
  ],
  remoteErrTimeout: [
    '远端探测超时（已尝试自动清理临时终端）',
    'Remote probe timed out (temporary terminal cleanup attempted)'
  ],
  remoteErrCancelled: [
    '远端探测已取消（已尝试自动清理临时终端）',
    'Remote probe cancelled (temporary terminal cleanup attempted)'
  ],
  remoteErrInvalidOutput: [
    '远端返回的结构化结果校验失败（随机数/批次/平台/目标完整性不匹配）',
    'Remote structured output failed validation (nonce/batch/platform/target completeness mismatch)'
  ],
  remoteCleanupWarningBanner: [
    '警告：未能确认关闭 {0} 上的临时探测终端（{1}），请在该主机手动检查并关闭。',
    'Warning: Could not confirm closure of temporary probe terminal ({1}) on {0}. Please inspect and close it manually.'
  ],
  remoteErrCliUnavailable: ['本机未找到可用的 Orca CLI', 'Local Orca CLI unavailable'],
  remoteErrFailed: ['远端探测执行失败', 'Remote probe execution failed'],
  netStatusOnline: ['本机有可用接口', 'Interfaces active'],
  netStatusTailscaleOnly: ['仅 Tailscale', 'Tailscale only'],
  netStatusOffline: ['无活跃接口', 'No active interface'],
  netStatusUnavailable: ['状态未知', 'Status unknown'],
  errTimeout: ['超时', 'timed out'],
  errDns: ['DNS 解析失败', 'DNS failure'],
  errRefused: ['连接被拒绝', 'connection refused'],
  errReset: ['连接重置', 'connection reset'],
  errTls: ['TLS 握手失败', 'TLS handshake failure'],
  errNetworkUnreachable: ['网络不可达', 'network unreachable'],
  errCancelled: ['已取消', 'cancelled'],
  errOther: ['请求失败', 'request failure'],
  egressErrDisabled: ['外部查询已关闭', 'External lookup is off'],
  egressErrRemote: ['不支持从此主机查询公网出口', 'Public egress lookup unavailable on this host'],
  egressErrRateLimited: ['触发冷却限流，请稍后再试', 'Rate-limited; wait before retrying'],
  egressErrFailed: ['公网出口查询失败（{0}）', 'Public egress lookup failed ({0})'],
  loadError: [
    '无法连接到 NetCheck 插件 Worker：{0}',
    'Could not reach NetCheck plugin worker: {0}'
  ],
  rateLimitedBanner: [
    '操作过于频繁，请在 {0} 秒后重试。',
    'Too many requests. Try again in {0} seconds.'
  ],
  conflictBanner: [
    '当前已有探测正在执行，请等待本轮完成。',
    'A probe run is already in progress. Please wait for it to finish.'
  ],
  settingsErrorBanner: [
    '保存设置失败，请检查 Orca 插件权限或稍后重试。',
    'Failed to save setting. Check plugin permissions or retry.'
  ],
  cliPartialHint: [
    '部分本机 Orca CLI 主机元信息读取失败（{0}），主机列表可能不完整。',
    'Some local Orca CLI host metadata reads failed ({0}); the host list may be incomplete.'
  ],
  emptyMachines: [
    '暂未发现已配对主机，仅展示本机。',
    'No paired hosts discovered; showing this machine only.'
  ],
  successTimeAria: ['网络可达，平均 {0} 毫秒', 'Network reachable, average {0} ms'],
} as const

export type MessageKey = keyof typeof MESSAGES

export function translate(
  locale: ResolvedLocale,
  key: MessageKey,
  ...args: Array<string | number>
): string {
  const pair = MESSAGES[key]
  const template = locale === 'zh-CN' ? pair[0] : pair[1]
  return template.replace(/\{(\d+)\}/g, (_, indexText: string) => {
    const idx = Number(indexText)
    return idx >= 0 && idx < args.length ? String(args[idx]) : ''
  })
}
