# Orca NetCheck

独立的 Orca 社区网络诊断插件（仅关注网络，不包含 CPU、内存或磁盘指标）。

A standalone community network diagnostics plugin for Orca (network only — no CPU, memory, or disk metrics).

## 功能概览 / Features

- **多机首屏对比、列表内一键启用与自动去重**：宽屏展示 `设备 | 出口地区 | GitHub | OpenAI | Anthropic | Gemini` 四列对比与列聚焦；窄侧栏（`<= 890px`）合并为单格四枚固定顺序状态徽标（`✓` / `!` / `◷` / `–`），并对离线（`未连接`）、不支持（Windows / 仅 SSH）、未检测与可授权未启用明确区分展示。对可授权但未启用的配对主机，在列表内直接展示「启用探测 / Enable checks」按钮（宽屏合并 4 个服务格，窄屏放服务列），点击仅为该机持久开启并立即探测，展示进度、失败与可重试。右上角统一展示最近一次全量复测完成的相对更新时间（悬停/聚焦查看绝对时间），仅真实网络异常显示警告横幅；顶栏收拢为单个“设置”齿轮按钮（含语言、外观、默认关闭的 5/15/30 分钟可选可见态自动刷新与公网出口开关，支持 `Esc` 关闭与焦点恢复）。当配对环境通过 `orcadDeployment.sshTargetId` 唯一一对一关联底层 SSH 目标时，自动合并为一行展示配对主机，绝不凭同名或回环 IP 误合并。
- **主列表只看网络可达性与延迟、简化设备详情**：主列表、窄屏徽标、提示与汇总仅按网络可达性与延迟展示，收到有效 HTTPS 响应（含 200/401/403/429/5xx）即视为网络可达，不因 HTTP 状态码报网络异常，亦不暗示账户已获授权或业务可用；保留真实超时、DNS/TCP/TLS 错误与部分采样失败告警。默认展开设备详情展示简明结论、四服务耗时简表、连接方式、重新检测与停用并清除结果；HTTP 状态码（含混合响应分组统计与逐次采样）、DNS/TCP/TLS/TTFB 分段与连接细节按需展开于「技术详情」。
- **简明连接标签与基于证据的 SSH 路径识别**：主列表使用简明标签（`本机`、`Orca Relay`、`SSH`、`SSH · 局域网`、`SSH · Tailscale`）。仅当可靠关联活跃 SSH 套接字且经本机直连局域网路由或精确匹配 Tailscale 对端时才升级为 `SSH · 局域网` / `SSH · Tailscale`；无法可靠关联、仅配置或存在歧义时保持 `SSH`，绝不凭 `127.0.0.1`、私网 IP、`100.64/10`、主机名或 `utun` 单独推断，不混淆 Tailscale SSH 认证、DERP 与 Orca Relay。
- **公网出口默认开启（IPinfo 优先，Cloudflare 降级）**：首次打开面板自动查询本机出口，“全部复测”同步刷新，已显式启用的配对远端从各自出口查询。固定按顺序先请求 `https://ipinfo.io/json`，仅在超时、HTTP 429、失败或无有效 IP 时顺序降级到 `https://www.cloudflare.com/cdn-cgi/trace`（仅解析 `ip` 与 `loc`，绝不以 `colo` 推断城市或混合来源）。对方仅可见调用方出口 IP，不额外发送主机名或内网信息；结果仅在内存中按主机隔离缓存 30 分钟，不落盘；可随时在设置或详情中关闭并立即取消/清空（涵盖本机与进行中的远端出口查询），同时在独立插件存储写入明确关闭标记（兼容已有 `false`），即使 `settings.json` 损坏或不可读返回空对象也不会重新开启，仅在用户主动重新开启且写入成功时清除，读写异常均保守关闭。
- **经 Orca 配对的可选远端探测（macOS / Linux 配对机）**：配对主机默认关闭远端探测（不会用本机结果冒充）；Windows 配对主机暂不支持远端探测。用户按机器显式启用后，通过官方 `orca` / `orca-ide` CLI `--environment` 仅在目标配对机的本地工作区（`hostId === 'local'`，拒绝 SSH 二跳）新建带唯一随机标题的独立临时终端（切至用户目录，不占用已有终端；退出与停用时在宿主 2 秒预算内等待关闭，超时/取消/迟到等未能确认关闭的路径一律绑定该自建唯一标识持久化并跨批次与重启保留告警，启动后台异步补扫不阻塞首屏且避免与在途探测并发冲突，仅在确认关闭后消除告警，绝不触碰用户终端），仅探测固定四项公开 HTTPS 服务并在目标机本地计时（不含 Relay 往返），校验随机标记、批次、目标平台、四项完整度与 64 KB 有界输出，采用本机接收时间计时以防远端时钟偏移，不保存终端原文或密钥。已启用远端主机的核验主机名、内网/Tailscale IP 快照与探测结果缓存在插件存储（`storage:own`）中，关闭该主机探测时立即中止进行中的探测并从内存与存储清除。注意：远端探测命令可能会留在目标用户 Shell 历史记录中。
- **真实直连 HTTPS 分段探测**：仅针对固定公开 HTTPS 端点（GitHub、OpenAI、Anthropic、Gemini）发起直连重复采样（未使用系统代理，支持 250 ms Happy Eyeballs IPv6/IPv4 双栈回退），输出真实 `DNS / TCP / TLS / TTFB` 分段均值、成功率与波动范围，区分 `2xx/3xx`、`HTTP 401`、`HTTP 403`（访问被拒）、`HTTP 4xx/5xx` 服务错误、部分网络失败与网络层不可达（全阶段统一超时释放）。
- **严格五段连接证据边界**：展开详情分列展示 `Orca 配置路径`、`实际会话路径`（Host API 1.10 无实测传输回执时诚实标“未知”）、`Tailscale 设备间路径`（仅精确 IP 或完整 `*.ts.net` 域名匹配，与 Orca Relay 独立）、`SSH 认证方式`（严禁按 IP 推断）及 `探测来源`。

## 权限与子进程披露 / Capabilities & Subprocess Disclosure

- **Orca Host API 最小权限**：仅申请 `workspace:read`、`storage:own`、`settings:own`。
- **本机只读 CLI 与可选远端临时终端**：
  - 按平台选择 Orca CLI（macOS 为 `orca`，Linux 为 `orca-ide` 以免误调 GNOME 读屏软件 `orca`，Windows 为 `orca.exe`）：读取 `environment list --json` / `host list --json`；仅当用户在某台配对主机上显式启用远端探测并点击探测时，通过 `--environment` 创建并在结束后立即关闭独立临时终端执行固定只读探测脚本。
  - 可选 `tailscale status --json`（可在插件设置 `enableTailscaleStatus` 关闭）：仅读取本机对端列表。

## 本地开发、测试与打包 / Build, Test & Package

要求 Node.js 22+（实测 Node 24）。运行时零依赖；开发/构建工具声明在 `package.json` 的 `devDependencies` 中。

```sh
# 0. 安装开发依赖（含 Playwright 浏览器如需运行 UI 交互测试：npx playwright-core install chromium）
npm install

# 1. 类型检查与构建
npm run typecheck
npm run build

# 2. 运行单元测试
npm run test:unit

# 3. 运行 Playwright 无头 UI 交互测试（后台运行不抢焦点）
ORCA_BACKGROUND_LAUNCH=1 npm run test:ui

# 4. 生成可分发压缩包（dist-packages/orca-netcheck-0.1.0.tar.gz 与 .zip + SHA256SUMS.txt）
npm run package
```

## Orca 校验、桌面加载与卸载 / Validation, Desktop Loading & Uninstall

```sh
# 结构校验
orca plugin validate /path/to/orca-netcheck-0.1.0

# 1. 先探测本次目录对应的权限摘要与指纹（不运行代码）
orca plugin dev load /path/to/orca-netcheck-0.1.0 --json

# 2. 核对权限后按实际返回指纹批准加载
orca plugin dev load /path/to/orca-netcheck-0.1.0 --approve <实际返回的指纹>

# 3. 在侧栏打开面板或无头截图
orca plugin open local.netcheck --panel netcheck
orca plugin shot local.netcheck --panel netcheck --width 960 --out netcheck-wide.png

# 卸载开发测试版
orca plugin dev unload /path/to/orca-netcheck-0.1.0
```

## 已知边界 / Known Limits

- 完整架构决策与模块边界说明见源码仓库中的 `docs/ARCHITECTURE.md`。
- Windows 配对主机暂不支持远端探测；Orca Relay 通道尚未经真实 Relay 实测验证。
- Orca Host API 1.10 未暴露实时底层传输/Relay 握手回执，因此远端主机的“实际会话路径”与“SSH 认证方式”诚实显示为 `未知`。
- HTTPS 探测为目标机直连 socket 探测（未使用系统代理），若环境依赖代理访问目标 API，直连失败属于预期并在详情中说明。
