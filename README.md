# dsh-mcp-anywhere：DSH 远程控制网关插件

[![version](https://img.shields.io/badge/version-v1.6.3-blue)](https://github.com/a1417091141/dsh-mcp-anywhere/releases) ![license](https://img.shields.io/badge/license-MIT-green) ![tools](https://img.shields.io/badge/tools-63%20%2B%20gateway__tools-orange) [![CI](https://github.com/a1417091141/dsh-mcp-anywhere/actions/workflows/ci.yml/badge.svg)](https://github.com/a1417091141/dsh-mcp-anywhere/actions/workflows/ci.yml) ![platform](https://img.shields.io/badge/platform-Windows-lightblue) ![IPv6](https://img.shields.io/badge/IPv6-dual--stack-purple)
[![dsh.so risk](https://cdn.dsh.so/badge/dsh-mcp-anywhere-a1417091141.svg)](https://www.dsh.so/artifact/dsh-mcp-anywhere-a1417091141/?ref=badge)
[![dsh.so install · dsh 0.2.3-alpha.4](https://cdn.dsh.so/badge/install/dsh-mcp-anywhere-a1417091141@0.2.3-alpha.4.svg)](https://www.dsh.so/artifact/dsh-mcp-anywhere-a1417091141/?ref=badge-install)

给 DeepSeek Harness（DSH）用的插件 + MCP 网关服务。装好后，外部 MCP 客户端可以通过网络连接这台 Windows 电脑：读写文件、执行命令、派活给 DSH，另外还有完整的桌面控制和真实浏览器自动化（读页面、点元素、填表单、执行脚本），共 **63 个工具**，支持 IPv4 / IPv6 双栈接入，全部由一块内置面板统一管理。

仓库地址：https://github.com/a1417091141/dsh-mcp-anywhere

## 目录

- [界面预览](#界面预览)
- [功能总览](#功能总览)
- [快速开始](#快速开始)
- [给智能体的安装说明](#给智能体的安装说明)
- [客户端怎么连](#客户端怎么连)
- [独立运行（不用 DSH）](#独立运行不用-dsh)
- [管理面板](#管理面板)
- [高危操作策略](#高危操作策略)
- [工具清单（63 个）](#工具清单63-个)
- [安全警告（重要）](#安全警告重要)
- [常见问题](#常见问题)

## 界面预览

<p>
<img src="docs/images/panel-gateway.png" width="300" alt="网关面板">
<img src="docs/images/panel-danger-policy.png" width="300" alt="高危操作策略">
</p>

网关面板：运行状态、对外地址（本机 / 公网 IPv4 / 公网 IPv6）、令牌与网关设置，一屏管完。高危操作可在面板里设为全部允许 / 弹窗确认 / 全部禁止。

<img src="docs/images/panel-danger-approval.png" width="560" alt="高危操作批准弹窗">

选「弹窗确认」时，高危调用会先停住，面板弹出批准框显示工具名与具体内容，点允许才执行，90 秒超时自动拒绝。

**English** — Turn a Windows PC into a network MCP server for DeepSeek Harness (DSH): files, shell, full desktop control, real browser automation and DSH task delegation behind a bearer token — 63 tools, managed from a built-in panel with connection history, per-tool toggles, a high-risk approval policy, security logs and one-click self-update. Works with any MCP client, not just DSH. Since v1.6.3 the gateway binds 127.0.0.1 / ::1 by default (tunnel / reverse-proxy setups); direct-IP deployments (LAN or public IP:port) must set `DSH_MCP_HOST=0.0.0.0`. Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md). Full English documentation: [docs/DETAIL.en.md](docs/DETAIL.en.md). A live, captured tool-usage walkthrough is in [docs/DEMO.md](docs/DEMO.md).

## 功能总览

- **文件与命令**：读、写、搜索、压缩、哈希校验，执行 shell 命令——全部限制在可配置的工作根目录内
- **桌面控制**：截图（支持缩放与 JPEG 输出）、OCR 找字、找色、找图、界面结构树、鼠标键盘、窗口管理、进程管理、剪贴板
- **浏览器自动化**：基于 CDP 驱动 Edge/Chrome 等 Chromium 浏览器——读页面、点元素、填表单、执行脚本、导出 PDF、看网络请求、管理 Cookie、设备模拟，支持 iframe 与多标签页
- **DSH 联动**：把任务派给本机 DSH 并拿回结果；DSH 桌面会话也会自动接入同一套工具
- **安全管控**：Bearer 令牌鉴权，同一地址 10 分钟内令牌错 10 次即封禁 15 分钟（防暴力猜测，本机直连不受影响）；高危操作三档策略（全部允许 / 弹窗确认 / 全部禁止）；连接与安全日志可审计
- **管理面板**：运行状态、连接者、工具开关、浏览器设置、版本更新，都在 DSH 里点开即用
- **光标控制指示**：智能体操作鼠标键盘时，光标旁显示圆环和它的名字，一眼看出谁在控制（面板可关）
- **IPv6 双栈**：网关同时监听 IPv4 与 IPv6；电脑有公网 IPv6 时可直连、无需端口转发，面板「对外地址」会直接列出公网 IPv6 地址并可一键复制
- **零运行时依赖**：网关依赖已打包在 `node_modules`，借 DSH 内嵌的 Node 运行，不需要另装 Node.js、Python

## 包里有什么

- 插件本体（本文件夹根目录）：在 DSH 里启停网关、管理令牌、查看连接者，面板有三个入口（见下）
- `server.js` + `src/gateway/`：网关服务本体，依赖已经打包在 `node_modules` 里，不用再装任何东西
- 文档：[工具使用演示](docs/DEMO.md)（真实调用记录） · [详细说明](docs/DETAIL.md) · [English](docs/DETAIL.en.md)

## 环境要求

- Windows 10/11
- 已安装 DeepSeek Harness
- 浏览器控制需要 Chromium 内核浏览器（Edge 系统自带即可，也支持 Chrome、Brave、Vivaldi、Opera、360、QQ 浏览器等，自动检测）
- 桌面控制（截图/键鼠）需要电脑处于解锁状态；锁屏时只能用文件和命令类工具

## 快速开始

任选一种安装方式：

1. **插件市场**：在 DSH 插件市场里找到 dsh-mcp-anywhere 直接安装。
2. **npm 包名**：在 DSH「插件 → 添加插件」里填入包名 `dsh-mcp-anywhere` 安装；或命令行执行 `dsh plugin add dsh-mcp-anywhere`。
3. **手动安装**：到 [Releases](https://github.com/a1417091141/dsh-mcp-anywhere/releases) 下载最新版 `dsh-mcp-anywhere-X.Y.Z.tgz`，解压到任意位置；在 DSH 里「插件 → 添加插件」选择这个文件夹。
4. **Git 克隆**：`git clone https://github.com/a1417091141/dsh-mcp-anywhere.git`，然后在根目录执行一次 `npm install`（只有这种方式需要；市场与 npm 包名安装会自动装好依赖，手动包的依赖已打包好）。

然后：

1. 重启一次 DSH
2. 打开插件面板，点「启动网关」
3. 令牌会自动生成，保存在 `%USERPROFILE%\.dsh\dsh-mcp-anywhere\token.txt`，也可以在面板里查看和修改


## 给智能体的安装说明

如果你是一个正在读这份 README 的智能体，这一节是写给你的。先判断你要做的是哪件事：

- **只是使用**一台已经架好的网关 → 不需要安装任何东西，跳到本节最后的「连接已有网关」。
- **在这台电脑上安装插件**（本机有 DSH）→ 按下面步骤走。
- **本机没有 DSH，只想跑网关本体** → 看 [独立运行说明](docs/standalone.md)，不要装插件。

### 先取得主人批准（必须）

本插件的能力等同于对这台电脑的完整远程控制：执行任意命令、读写删除任意文件、控制鼠标键盘和浏览器。**没有这台电脑主人的明确同意，不要安装、不要启动。** 

### 安装步骤（本机有 DSH 时）

1. 取得代码，任选一种：
   - 插件市场：在 DSH 插件市场搜索 `dsh-mcp-anywhere` 安装（依赖已打包，无需其他操作）。
   - npm 包名：在 DSH「插件 → 添加插件」填入包名 `dsh-mcp-anywhere`，或命令行执行 `dsh plugin add dsh-mcp-anywhere`（依赖自动安装，无需其他操作）。
   - Release 包：从 [Releases](https://github.com/a1417091141/dsh-mcp-anywhere/releases) 下载最新版 `dsh-mcp-anywhere-X.Y.Z.tgz`，解压到任意目录，再到 DSH「插件 → 添加插件」选择该目录（依赖已打包）。
   - Git 克隆：`git clone https://github.com/a1417091141/dsh-mcp-anywhere.git`，然后在仓库根目录执行 `npm install`（只有这种方式需要装依赖）。
2. 重启 DSH。
4. 在插件面板点「启动网关」（若设置里开了「跟随DSH启动」，重启 DSH 后会自动启动，无需这一步）。
5. 读取令牌：`%USERPROFILE%\.dsh\dsh-mcp-anywhere\token.txt`（首次启动自动生成）。
6. 自检：请求 `GET http://127.0.0.1:8787/health`，返回 `ok` 与版本号即网关正常（带 `Authorization: Bearer <令牌>` 时还会返回工具数、根目录等详情）。再按 MCP 协议验证一次：向 `http://127.0.0.1:8787/mcp` 发送 `initialize`（请求头带 `Authorization: Bearer <令牌>`），保存返回的 `mcp-session-id`，发送 `notifications/initialized` 后调用 `sys_info`，能返回系统信息即全链路通。

### 连接已有网关（只是使用时）

向网关主人索取连接配置（地址 + 令牌），填进你的 MCP 客户端配置：

```json
{
  "mcpServers": {
    "local-dsh": {
      "type": "http",
      "url": "http://<网关地址>:8787/mcp",
      "headers": { "Authorization": "Bearer <令牌>" }
    }
  }
}
```

注意两点：网关是**会话制**的，握手后保存 `mcp-session-id` 并在后续请求中复用，不要每次调用都重新握手；工具默认**按需展开**，会话开始时只有 `gateway_tools` 一个入口工具，先调用它展开，其余工具才会出现在列表里。

### 常见问题（智能体自查）

- 返回 401：令牌不对或已被更换，找主人要当前令牌，不要反复重试。
- 返回 429：同一地址令牌错误次数过多，已被临时封禁，按 Retry-After 等待后再试。
- 连接被拒 / 端口无响应：网关没启动，请主人从面板启动，或确认这台电脑开着、DSH 在运行。

## 客户端怎么连

- MCP 地址：`http://<这台电脑的公网 IP 或域名>:8787/mcp`
- 请求头：`Authorization: Bearer <令牌>`
- **监听地址（v1.6.3 起默认 127.0.0.1）**：直接 `node server.js` 启动、或首次安装插件时，网关默认只听本机回环（127.0.0.1 与 ::1），适合 Cloudflare Tunnel / Tailscale / 本机反向代理。**要用 IP 直连（局域网 IP、公网 IP:端口、公网 IPv6），必须把监听地址设为 `0.0.0.0`**：面板「设置 → 监听地址」，或环境变量 `DSH_MCP_HOST=0.0.0.0`。`start-gateway.bat` 与 `start-gateway.ps1` 已默认写 0.0.0.0；之前在面板里保存过设置的老用户保留原来的值，不受影响
- 只在局域网用就填内网 IP；要公网访问，需要在路由器上把 8787 端口转发到这台电脑，并放行 Windows 防火墙（以管理员身份运行一次 `start-gateway.ps1` 可自动放行）
- **IPv6**：网关同时监听 IPv6。电脑有公网 IPv6 时（面板「对外地址」里会直接列出，可一键复制），用 `http://[<IPv6 地址>]:8787/mcp` 直连，不需要端口转发；能否从外网连入取决于路由器/光猫的 IPv6 防火墙设置
- 任何标准 MCP 客户端都可以连，不限于 DSH

## 管理面板

同一套面板有三个入口，功能完全一样：

- 会话窗口顶部的「MCP 开」按钮，点开向下弹出
- DSH「设置」页左侧导航里的「MCP 网关」
- 插件页里本插件的设置区

面板里可以：

- 启动 / 停止 / 重启网关，查看运行状态和对外地址（本机 / 局域网 / 公网 IPv4 / 公网 IPv6），一键自检外网连通
- 查看、修改、随机生成令牌，一键复制完整的连接配置
- 看「连接者」：谁连着、调了多少次、最近做了什么（同一 IP 的多个会话合并成一行显示，每个 IP 显示最近 10 条操作记录），可以把某个连接者踢下线（只是断开会话，不是封 IP，对方重连后还能进来）
- 逐个启用 / 禁用工具（比如不用桌面控制时把键鼠类工具关掉），高危工具在列表里标红
- 设置**高危操作策略**（见下）
- 看连接历史、安全日志（令牌错误的连接尝试）和完整操作日志（可在面板里直接翻看最近 150 条，也可打开原文件或清空）
- 改网关设置：端口、监听地址、超时、回传上限、公网地址、网关目录、开机自启
- 改浏览器设置：默认浏览器、无头模式、每次新开浏览器
- 检查更新：有新版时点「更新到 vX」一键下载安装


### 绑定域名自动检测

如果这台电脑已经通过某种方式绑定了域名，面板的「外网地址」会自动检测并优先展示域名地址（复制出的客户端配置直接就是域名版），顺序是：手动设置的公网地址 > 检测到的绑定域名 > 公网 IP。可检测的来源包括 Cloudflare Tunnel、nZucchini、frp、Tailscale、Caddy、nginx 的反向代理配置，以及最后的反向 DNS 确认。检测结果有缓存，不会每次打开面板都重扫。

## 高危操作策略

这几类工具威力大、风险高：`shell`（执行命令）、`delete_path`、`write_text`、`move_path`、`kill_process`、`dsh_run`、`browser_eval`、`write_file_base64`、`download_url`（页面执行脚本）。面板「网关设置 → 高危操作」提供三档统一管控，保存后立即对运行中的网关生效，不用重启：

- **全部允许**（默认）：调用直接执行
- **弹窗确认**：每次调用先停住，DSH 界面弹窗显示工具名与具体内容（命令原文、要写入的文件与内容预览、要结束的进程等），机主点「允许执行」才真正执行；90 秒无人批准自动拒绝
- **全部禁止**：这类调用直接拒绝

## 工具清单（63 个）

- **文件与系统（19）**：sys_info、list_dir、read_text、write_text、read_file_base64、write_file_base64（二进制分片读写，支持偏移续传与整文件 SHA256 校验）、download_url（让电脑直接下载网址到本地，流式写入并校验 SHA256）、stat_path、search_text、find_files、file_hash、zip_compress、zip_extract、move_path、copy_path、delete_path、shell（支持 background 后台运行）、job_status、job_kill（后台任务状态与结束）
- **DSH 联动（2）**：dsh_run（把任务派给本机 DSH 并拿回结果）、dsh_sessions（列出 DSH 会话）
- **桌面控制（24）**：screen_info、screenshot（截图，支持区域、scale 缩放与 JPEG 输出）、screenshot_window、wait_screen_change（等画面变化并稳定）（截单个窗口）、find_on_screen（OCR 找字，返回行/词坐标）、find_color（找色）、find_image（找图）、ui_tree（界面结构树）、mouse_move、mouse_click、mouse_drag、mouse_scroll、type_text、key_press、list_windows、focus_window、window_control、open_app、list_processes、kill_process、clipboard_get、clipboard_set、notify、wait
- **浏览器控制（18）**：browser_launch、browser_pages、browser_navigate（打开网址、前进、后退、刷新）、browser_read（读正文与可交互元素，带引用编号，支持 iframe）、browser_click、browser_fill（按引用编号、CSS 选择器或可见文字操作）、browser_keys、browser_eval、browser_screenshot（可整页）、browser_wait、browser_upload、browser_downloads、browser_pdf（导出 PDF）、browser_network（网络请求记录）、browser_cookies、browser_hover、browser_drag、browser_emulate（设备模拟）

外加一个按需展开模式的展开入口 gateway_tools（不算在 63 个里）。

### 浏览器控制说明

- 控制的是网关自带的**独立持久配置**：登录态能保留、窗口可见、随时人工接管；控制不了你日常用的浏览器配置，这是 Chromium 的限制（禁止调试端口接管默认配置），任何工具都绕不过去
- 面板「浏览器设置」可调：默认浏览器（自动检测本机已安装的 Chromium 浏览器：标准路径、App Paths、注册表三级查找）、无头模式、每次启动时新开浏览器。受控浏览器始终使用网关自己的配置目录，从不读写你日常浏览器的配置文件（对其登录态没有任何影响），也无需关闭日常浏览器
- **隔离上下文**：`browser_launch` 传 `context` 名字可开一个 Cookie、存储、标签页完全隔离的上下文，多个任务并行互不干扰，默认上下文的登录态不受影响

## DSH 自己也能用这些工具

插件启用后，DSH 的桌面会话会自动接入网关的全部工具（名字带 `mcp__gateway__` 前缀），不用再单独配 MCP 客户端。令牌在面板里改掉后会自动同步，DSH 那边不用手动更新。

另外网关默认开启「工具按需展开」：新的 MCP 会话一开始只露出一个展开入口，模型需要时再按需展开其余工具的定义，省上下文（工具定义每一步都要占几千 token）。这个开关不放在面板里，默认一直开着。

## 独立运行（不用 DSH）

下载 Release 的 tgz 解压后，双击根目录的 `start-gateway.bat` 即可启动网关，不需要打开 DSH：

- 自动查找 Node（系统 Node 或 DSH 自带 node.exe）；都没有时会提示并可打开 Node.js 下载页
- 启动时打印本机与局域网连接地址、令牌文件位置，并检查 GitHub 是否有新版
- 配置在 bat 顶部 CONFIG 区直接改：端口、监听地址、超时、回传上限、高危策略等，保存即生效
- 端口被占用（网关已在运行）会明确报错，不会重复启动
- 网关崩溃后自动重启；关闭控制台窗口即停止，再双击重新启动
- 开机自启：`start-gateway.bat autostart-on` 注册，`autostart-off` 取消

首次启动会自动生成令牌（`%USERPROFILE%\.dsh\dsh-mcp-anywhere\token.txt`），把连接地址和令牌填到任意 MCP 客户端即可使用。独立运行时没有 DSH 面板，设置靠 bat 配置区和环境变量。

## 可选配置（环境变量）

- `DSH_MCP_PORT`：端口，默认 8787
- `DSH_MCP_HOST`：监听地址，默认 `127.0.0.1`（同时听 `::1`）；IP 直连部署设 `0.0.0.0`（同时听 `::`）
- `DSH_MCP_MAX_SESSIONS`：同时在线的 MCP 会话上限，默认 32，满了新连接挤掉最久没活动的会话
- `DSH_MCP_SESSION_IDLE_MS`：会话空闲回收时间，默认 1800000（30 分钟）
- `DSH_MCP_ROOT`：文件和命令工具的工作根目录，默认是用户主目录
- `DSH_MCP_TOKEN`：指定令牌，不设则用令牌文件里的
- `DSH_MCP_DIR`：网关服务目录，默认是插件根目录，一般不用改

## 安全警告（重要）

拿到令牌的人，等于拿到这台电脑的完整控制权：文件、命令、屏幕、鼠标键盘都能操作。所以：

- 令牌只发给完全可信的人，绝对不要公开发出来
- 不用的时候，在插件面板里把网关停掉
- 公网端口转发建议只在需要时开启；链路是明文 HTTP，有条件的话在前面套一层 HTTPS 反向代理或改走 Tailscale / Cloudflare Tunnel
- 担心令牌泄露时，把「高危操作」设为弹窗确认或全部禁止：最危险的几类操作会先经你本人批准（或直接拒绝），令牌被盗也动不了关键东西
- 发现安全漏洞请按 [SECURITY.md](SECURITY.md) 通过 GitHub 私密安全通告报告，不要公开提 issue

## 常见问题

- 截图失败或黑屏：多半是屏幕锁了，解锁后重试
- 外网连不上：先在面板点「自检外网连通」看卡在哪一步；局域网能连、外网不能，多半是路由器没做 8787 端口转发或防火墙没放行；走 IPv6 直连则检查光猫 / 路由器的 IPv6 防火墙是否放行
- 调用返回 401：令牌不对，或令牌已在面板里刷新过；把客户端配置里的令牌换成面板上的当前令牌，再重新连接
- 插件面板里网关目录不对：面板设置里可以改；或者删掉 `%USERPROFILE%\.dsh\dsh-mcp-anywhere\settings.json` 恢复默认
- DSH 会话里看不到 `mcp__gateway__` 工具：重启一次 DSH；还不行就检查插件是否启用
- DSH 装在非默认盘：网关由插件启动时会自动按宿主程序的位置定位 DSH，一般不用管
- 面板里没有 IPv6 地址：说明当前网卡没有公网 IPv6（只有 fe80 开头的局域网地址时不会显示）；双网卡时看有公网 IPv6 的那块网卡是否启用
- 浏览器找不到：面板浏览器设置里看自动检测结果；非标准安装路径会通过注册表查找，一般都能识别

## 开源协议

MIT License，见 [LICENSE](LICENSE) 文件。
