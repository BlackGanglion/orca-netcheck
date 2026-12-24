# Orca NetCheck

Orca 的网络诊断插件，帮你一眼比较本机与已配对远端主机访问 GitHub、OpenAI、Anthropic、Gemini 的网络连通性与延迟。

![Orca NetCheck 宽屏概览界面（0.1.0 示例数据）](docs/images/netcheck-overview-wide.png)
*宽屏概览（匿名示例数据，展示多机延迟对比、SSH 连接标签、一键启用远端探测与状态区分）。*

## 快速开始

环境要求：Orca 桌面端 `>= 1.4.259`、Node.js `22+`。

### 1. 构建并加载到 Orca

```sh
git clone https://github.com/BlackGanglion/orca-netcheck.git
cd orca-netcheck
npm install && npm run build && npm run package
tar -xzf dist-packages/orca-netcheck-0.1.0.tar.gz -C /tmp

# 查看插件权限与审批指纹，确认后替换 <fingerprint> 批准加载
orca plugin dev load /tmp/orca-netcheck-0.1.0 --json
orca plugin dev load /tmp/orca-netcheck-0.1.0 --approve <fingerprint>
```

> 如需卸载开发版，执行 `orca plugin dev unload /tmp/orca-netcheck-0.1.0`。

### 2. 打开面板并开始使用

1. **打开面板**：在 Orca 右侧栏点击 **NetCheck · 网络诊断**，或运行 `orca plugin open local.netcheck --panel netcheck`。
2. **启用远端探测**：在列表中找到已配对的 macOS / Linux 主机，点击 **「启用探测」** 即可仅为该机开启并立即检测；如需停用，展开该设备详情点击 **「停用并清除结果」**。
3. **复测与自动刷新**：点击右上角 **「全部复测」** 刷新本机及已启用的远端主机；也可在右上角 **「设置」** 中切换中/英文、亮/暗主题，或按需开启仅在面板可见时生效的定时自动刷新（默认关闭，可选 5 / 15 / 30 分钟）。

<p align="center">
  <img src="docs/images/netcheck-detail-narrow-dark.png" alt="Orca NetCheck 窄侧栏暗色模式与设备详情（0.1.0 示例数据）" width="380">
</p>
<p align="center"><em>窄侧栏暗色模式与简化设备详情（匿名示例数据，HTTP 状态码、逐次采样与分段耗时收纳在「技术详情」中按需展开）。</em></p>

## 权限与隐私说明

- **最小权限**：仅申请 `workspace:read`、`storage:own`、`settings:own`；只做网络诊断，不采集 CPU、内存或磁盘信息。
- **远端临时终端**：配对远端探测默认关闭，仅支持 macOS / Linux 配对主机（暂不支持 Windows 与仅 SSH 主机）。启用并检测时会在目标设备创建独立临时终端并在完成后自动关闭，结果保存在本插件存储中，停用即清除。
- **公网出口查询**：默认开启，优先查询 `ipinfo.io/json`，仅在超时或失败时降级到 `cloudflare.com/cdn-cgi/trace`（仅取 IP 与地区码）；服务商仅可见出口 IP，结果仅在内存中保留 30 分钟，可随时在 **「设置」** 或本机详情中关闭并清除。
- **结果边界**：探测为目标机直连 HTTPS（不使用系统代理）。列表仅反映网络可达与平均延迟，收到有效 HTTPS 响应即视为网络可达，**不代表账号已获授权或 API 业务正常**；具体 HTTP 状态码、逐次采样和分段耗时可在设备详情的 **「技术详情」** 中查看。

## 架构与开发

- 架构决策、模块边界与安全细节见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。
- 本地构建、测试脚本与 CI 流程见 [package.json](package.json) 和 [.github/workflows/ci.yml](.github/workflows/ci.yml)。
- 开源协议：[MIT License](LICENSE)。
