# 开发日志（CHANGELOG）

本项目的所有重要变更都记录在这里。版本号遵循语义化版本；日期为发布日期（Asia/Shanghai）。

## [Unreleased]

### 改进
- 网关优先用系统 Node.js 运行（PATH 里的 `node`），不再用 DeepSeek Harness 的 exe 或其自带 node.exe：后者会锁住 DSH 安装目录，导致 DSH 无法自动更新。涉及面板启动网关、开机自启脚本（boot-start.cmd）和 `start-gateway.ps1`；找不到系统 Node 时仍回退到 DSH 运行时。

## [1.6.3] - 2026-12-21

工具数：63（另有展开入口 gateway_tools）。v1.6.2 之后的全部改动。

### 重要变化（升级前必读）
- **默认监听地址改为本机回环**：未配置时网关只听 `127.0.0.1` 与 `::1`（原为 `0.0.0.0` 与 `::`）。走 Cloudflare Tunnel / Tailscale / 本机反向代理的部署无需改动。**用 IP 直连的部署（局域网 IP、公网 IP:端口、公网 IPv6）必须把监听地址设为 `0.0.0.0`**（面板「设置 → 监听地址」或环境变量 `DSH_MCP_HOST=0.0.0.0`）。`start-gateway.bat` / `start-gateway.ps1` 仍显式使用 0.0.0.0；面板里保存过设置的老安装保留原值。
- **`/health` 不带令牌只回 `{ok, version}`**：根目录、令牌来源、工具列表、运行时长等详情需带 `Authorization: Bearer <令牌>`。面板状态、自检与自更新已改为带令牌请求。

### 安全
- zod 升级到 4.6.x（修复 GHSA-mrhx-c7xc-m3w5），本版锁定 zod 4.6.7、@modelcontextprotocol/sdk 1.32.3。
- 全部工具声明完整的 MCP 行为注解（readOnlyHint / destructiveHint / idempotentHint / openWorldHint + title），注册时缺项或自相矛盾直接拒绝；工具描述写明副作用。
- 新增 `SECURITY.md`：通过 GitHub 私密安全通告报告漏洞。

### 新增
- `screenshot` 新增 `grid` 参数：叠加按虚拟屏幕像素标注的坐标网格（每 100px 标签、50px 细线），点击定位可直接读图。
- 会话上限：同时在线 MCP 会话默认最多 32 个（`DSH_MCP_MAX_SESSIONS`），满了新连接挤掉最久没活动的会话；空闲回收时间可用 `DSH_MCP_SESSION_IDLE_MS` 调整（默认 30 分钟）。
- GitHub Actions CI（windows-latest、Node 24）：`npm ci`、`npm run check`、`npm test`、`npm audit --omit=dev`。
- `npm test` 测试：工具注解、UTF-8 截断解码、`/health` 鉴权分级。

### 改进
- `screenshot_window`、`find_on_screen`、`find_color`、`find_image` 改为内存截图，不再写临时文件；三个 find_* 标为只读，`screenshot_window` 因会聚焦/还原窗口标为非只读但无破坏性。
- `start-gateway.bat` 改为中文界面（cmd 用 GBK）；开机自启隐藏运行并使用独立计划任务名。
- 工具数在 README / 文档 / package.json 中统一为 63。

### 修复
- shell 输出在 maxBytes 处截断、或后台任务输出尾部恰好切在 UTF-8 多字节字符中间时，整段输出被误判为 GBK 而乱码；现在先裁到完整字符边界再判断编码。
- 网关停止时结束所有后台任务的整棵进程树，不再留下孤儿进程：覆盖 Ctrl+C / Ctrl+Break、关闭 bat 控制台窗口、SIGTERM、进程退出。新增带令牌的 `POST /shutdown` 优雅停止接口，面板「停止」先走它、超时再强杀。（注：`Stop-Process -Force` / `taskkill /F` 直接强杀网关仍无法清理。）
- 进程级 `unhandledRejection` 记录日志并继续服务；`uncaughtException` 记录日志后继续服务，60 秒内连续 5 次则干净退出（交给 bat 的崩溃自动重启）；主端口监听失败直接退出。错误写入状态目录 `gateway-errors.log`。
- 自更新：确认更新器真的启动，失败时回退为直接拉起。
- package.json 描述里的乱码（`鈥?`）改回破折号。

### 升级
面板「检查更新」一键更新，或 `dsh plugin add github:a1417091141/dsh-mcp-anywhere`，或下载 Release 的 tgz。改动涉及网关代码，更新后需重启网关。

## [1.6.2] - 2026-12-17

### 新增
- 独立运行脚本 `start-gateway.bat`：双击即可启动网关，不用打开 DSH；自动查找 Node、打印连接地址、检查新版、端口占用报错、崩溃自动重启、autostart-on/off 开机自启。

## [1.6.1] - 2026-12-16

### 新增
- 面板「开机自启」：登录时由计划任务隐藏拉起网关（使用 DSH 自带 node.exe，不打开 DSH 窗口）。
- `wait_screen_change`；截图提速（默认 1024 宽 / 质量 55、帧差跳过）。

## [1.6.0] - 2026-12-14

工具数：57 → 62（新增 read_file_base64、write_file_base64、download_url、job_status、job_kill）

### 新增
- **二进制文件读写**：`read_file_base64` / `write_file_base64` 按字节分片读写任意文件（图片、压缩包、安装包、视频），支持偏移续传，写完可返回整文件 SHA256。以前 read_text / write_text 只能处理 UTF-8 文本。
- **download_url**：让电脑直接把一个 http(s) 网址下载到指定路径，流式写入 .part 后改名，返回 SHA256，可传 expectSha256 校验、maxSize 限制大小。传大文件到电脑最快的方式。
- **shell 后台任务**：`shell` 新增 `background: true`，立即返回 jobId；`job_status` 查看运行状态、退出码与输出尾部（不传 jobId 列出全部），`job_kill` 结束整棵进程树。适合超过一分钟的安装、构建、下载，不再受客户端单次调用超时限制。
- **截图保存到路径**：`screenshot` 新增 `savePath`，配合 `returnImage: false` 只回元数据，方便不能显示图片的客户端取回原图。

### 改进
- **令牌失败限流**：同一地址 10 分钟内令牌错误 10 次即封禁 15 分钟（返回 429 + Retry-After），本机直连从不封禁；阈值可用 DSH_MCP_AUTH_MAX_FAILS / DSH_MCP_AUTH_WINDOW_MS / DSH_MCP_AUTH_BLOCK_MS 调整。失败日志改为异步批量写盘，不再每次失败同步写文件。面板状态新增当前封禁列表。
- **来源地址不再可伪造**：只有经本机反向代理/隧道转发（socket 为回环地址）时才采信 X-Forwarded-For；远程请求伪造该头不能冒充本机，也不能触发本机会话的工具自动展开。
- **window_control 最大化核实**：最大化前先从最小化还原，之后置前台并检查是否真的最大化，不生效时再发 SC_MAXIMIZE；返回值新增 maximized / minimized，仍未生效会给出提示。restore 也会置前台。
- **mouse_scroll**：新增 `notches` 参数（按格滚动）；delta 小于一格（120）时在结果里提示，避免误传 -5 这类无效值。
- **shell 描述**：提示嵌套引号用 powershell、长任务用 background；前台 timeoutMs 上限仍为 600000。
- `write_file_base64`、`download_url` 列入高危工具，受高危操作策略管控。

### 修复
- screenshot 区域模式坐标换算：元数据新增 regionX/regionY/regionWidth/regionHeight，描述补区域公式（原按 virtualWidth/width 换算误差数百像素）。

### 升级
面板自更新，或 `dsh plugin add github:a1417091141/dsh-mcp-anywhere`。改动涉及网关代码，更新后需重启网关。

## [未发布]

### 改进

- **截图默认省 token**：`screenshot` 与 `screenshot_window` 默认改为 maxWidth 1280 + JPEG（原 1600 + PNG），全图体积约降至 15%、像素约省三分之一，文字仍清晰可读；需要高清时传参即可恢复。工具描述新增引导：知道目标区域时优先区域/窗口截图、只看布局可用 scale=0.5、点击坐标按返回的 virtualWidth/width 换算。`browser_screenshot` 同步改为默认 JPEG 并新增 format/quality 参数，描述提醒优先用 browser_read 读文本、fullPage 谨慎使用。

## [1.5.1] - 2026-12-10

### 新增

- **跟随 DSH 关闭开关**：面板新增「跟随DSH关闭」开关（默认关闭），与原有的「跟随DSH启动」并排独立控制；开启后 DSH 退出（插件卸载）时网关一并停止，不再常驻。
- **面板点外部关闭**：点击面板以外的区域即可关闭头部面板，不必再点一次按钮。

### 文档

- 新增 `docs/standalone.md`：不装 DSH、单独运行网关的自助指南。
- README 新增「给智能体的安装说明」一节，方便把安装步骤直接交给智能体执行。

### 分发

- 首次发布到 npm：可用包名 `dsh-mcp-anywhere` 直接安装，与 GitHub Release、市场仓库直装三处版本一致。

## [1.5.0] - 2026-12-09

### 改进

- **目录拍平**：网关服务从 `server/` 子目录并入插件根目录（入口 `server.js`，模块在 `src/gateway/`），根 package.json 统一声明依赖。插件结构与 DSH 市场的仓库直装规范对齐：市场条目改为直接从 GitHub 仓库安装，不再需要单独的市场包，也不用再逐版本提 PR 更新条目。
- **自更新对市场安装同样可用**：更新器能识别 pnpm 管理的安装目录，只替换包文件、保留市场装好的依赖与链接结构；不用等市场按天刷新。

### 修复

- **自更新 gh 兜底下载失效**：更新脚本生成时一处变量被提前求值，导致点「更新」会在生成脚本阶段直接失败；改为在更新脚本运行时求值。

### 兼容

- 旧版保存的网关目录（指向 `<插件>/server`）会自动映射到新位置；更新时残留的旧 `server/` 目录会被清理。

## [1.4.3] - 2026-12-09

### 新增

- **绑定域名自动检测**：面板「外网地址」自动识别本机已绑定的域名并优先展示（Cloudflare Tunnel、nZucchini、frp、Tailscale、Caddy、nginx 配置，以及反向 DNS 确认）；优先级为手动设置的公网地址 > 检测到的域名 > 公网 IP，检测结果带缓存。

### 改进

- **握手会话纪律**：initialize 应答附带 instructions，提示客户端初始化一次后复用会话，减少面板「连接者」里的一次性记录。
- **连接历史按客户端区分**：历史聚合键由「令牌」改为「令牌 + 客户端名」，共用同一令牌的不同客户端各记各的，不再合并成一条。
- **sys_info 提速**：DSH 探测结果缓存 5 分钟，重复调用不再每次重新探测。
- **只读标注**：24 个只读工具补上 readOnlyHint 标注。

### 修复

- **shell 输出乱码**：输出收齐字节后一次性解码（UTF-8 优先、GBK 兜底），修复多字节字符被分块截断的乱码；输出上限改为按字节计算。
- **shell 超时残留进程**：超时后结束整个进程树，不再留下孤儿进程。
- **全量日志写入**：calls-full-log.jsonl 改为异步串行写入，10 MB 自动轮换（保留 .1/.2/.3）。
- **启动横幅令牌脱敏**：只显示首尾各 4 位。

## [1.4.2] - 2026-12-09

市场收录规范修复（awesome-dsh-plugin 收录 PR #21840 被标记 held: author 后处理）：

- 发版新增 npm 规范包：用 `npm pack` 生成带顶层 `package/` 目录的 `dsh-mcp-anywhere-1.4.2-npm.tgz` 作为 Release 附加资产，市场条目的 tarball 改指它，满足 pnpm/npm 解压规范；原标准包（顶层平铺、含 server/node_modules）保留为自更新与手动安装用。
- 自更新选包加固：检查更新优先按确切文件名 `dsh-mcp-anywhere-<版本>.tgz` 选标准包，不会误拿 -npm/-pnpm 后缀的市场包；更新脚本的 gh 兜底下载改为按确切资产名取包；解压时若发现 `package/` 包裹层会自动剥掉再替换文件。

## [1.4.1] - 2026-12-08

v1.4.0 之后的一批修复与简化。

### 新增

- **会话复活**：请求带已过期/未知的会话 id 时，网关不再直接回 404，而是把请求经回环重新初始化后在新会话上重放，并把新会话 id 随响应返回；客户端继续用旧 id 也会逐次复活。通知类（无 id）请求仍按规范回 404。会话模式与 30 分钟空闲过期保持不变。
- **DSH 桥接自动展开工具**：桥接连上网关后立即展开全部工具，新对话无需先调用 `gateway_tools`；桥接侧对会话类错误自动重连重试一次，模型一般感知不到会话过期。

### 改进

- **浏览器设置简化**：面板「浏览器设置」只保留无头模式一个选项，删去默认浏览器选择、每次新开浏览器、日常配置克隆三项；旧 `settings.json` 里的对应键在加载/保存时自动清除（迁移）。面板说明文案同步精简，无头模式只保留一句「勾选后浏览器不显示窗口」。
- **受控浏览器改用 Windows 系统默认浏览器**：服务端读 http/https 的 UserChoice ProgId，再从 `HKCR\<ProgId>\shell\open\command` 解析可执行文件路径，能找到 D:\\QQBrowser 这类非标准安装位置；仅当系统默认不是可受控的 Chromium 浏览器（或解析失败）时，才按 Edge、Chrome 顺序回退。
- **`browser_launch` 优先开日常窗口标签页**：目标浏览器已在日常运行（无调试口的主进程）、且未指定 `context`、未开无头时，直接在其现有窗口新建标签页打开网址，返回 `openedIn: "daily-browser"`、`controlled: false`，并注明该标签页带用户日常登录状态、但 `browser_read` / `browser_click` / `browser_fill` 无法读写它；需要全控制时关闭日常浏览器后再启动受控实例，或传 `context` 直接开受控实例。

### 验证

- **填表端到端通过**：受控 QQ 实例的干净隔离上下文中，`browser_fill` 填入的值从 DOM 读回一字不差，提交后落在结果页并带上所填参数。此前「填了不落地」的观察实为默认上下文里 QQ 起始页（`chrome://desk-search-host`）抢占当前页、旧 ref 打到错页面所致，并非 fill 本身失效。

## [1.4.0] - 2026-12-08

工具数 51 → 57。本版是浏览器增强、安全管控与远程体验的一次集中升级。

### 新增

- **浏览器工具 +6**：`browser_pdf`（页面导出 PDF）、`browser_network`（网络请求记录：状态码/耗时/失败项）、`browser_cookies`（查看 Cookie）、`browser_hover`（悬停）、`browser_drag`（拖拽）、`browser_emulate`（设备模拟：视口/触摸/UA）。
- **iframe 支持**：`browser_read` / `browser_click` / `browser_fill` 可操作 iframe 内的元素，包括跨域 iframe。
- **高危操作三档策略**：面板「网关设置 → 高危操作」可选全部允许 / 弹窗确认 / 全部禁止。弹窗确认时调用先停住，面板弹窗显示工具名与具体内容（命令原文、写入文件预览等），机主点允许才执行，90 秒超时自动拒绝；保存立即对运行中的网关生效。受管控工具：`shell`、`delete_path`、`write_text`、`move_path`、`kill_process`、`dsh_run`、`browser_eval`。
- **浏览器隔离上下文**：`browser_launch` 传 `context` 名字即可开隔离上下文（Cookie、存储、标签页与默认上下文分开），`browser_pages` 可列出、切换、关闭上下文，多任务并行互不干扰。
- **面板完整日志在线查看**：「查看」展开最近 150 条，中文工具名、本地时间、参数与结果摘要，不必再打开原始 JSONL 文件。
- **IPv6 双栈**：网关在 IPv4 之外同时监听 IPv6；面板「对外地址」新增公网 IPv6 地址行（枚举本机网卡的全球单播地址，双网卡也能正确显示），可一键复制。
- **截图体积控制**：`screenshot` / `screenshot_window` 新增 `scale`（比例缩放）、`format`（png/jpeg）、`quality` 参数；实测同一画面 JPEG 缩放后 58 KB，默认 PNG 为 740 KB。
- **使用演示文档** `docs/DEMO.md`（真实隔离实例的完整调用记录）、本开发日志、`docs/RELEASING.md` 发布流程。

### 改进

- **浏览器查找改注册表三级检测**：标准安装路径 → App Paths → 卸载注册表（按 DisplayName 匹配），不再依赖写死的盘符路径；QQ 浏览器等非标准安装也能自动找到。
- `browser_network` 耗时记录修复：页面跳转时未完成的请求现在会被结算而不是丢弃，重定向折叠进原条目，不再出现耗时为空、重复条目。
- 面板去掉底部的仓库地址行（Star 按钮保留）。

### 文档

- README、`docs/DETAIL.md`、`docs/DETAIL.en.md` 同步到 57 个工具与本版新功能。

## [1.3.1] - 2026-12-08

### 修复

- QQ 浏览器装在自定义路径时找不到的问题：浏览器可执行文件路径的探测修正。

## [1.3.0] - 2026-12-08

工具数 49 → 51。

### 新增

- **面板浏览器设置**：默认浏览器（自动检测本机已安装的 Chromium 浏览器）、无头模式、每次启动新开浏览器、使用日常浏览器配置副本（带登录态；复制时需日常浏览器关闭）。
- **找色找图**：`find_color`、`find_image`（模板匹配）；`find_on_screen` 返回行级与词级坐标。
- 桌面控制改常驻助手进程：键鼠不再每次现起进程，延迟大幅降低；`mouse_move` 支持平滑移动。

## [1.2.0] - 2026-12-08

工具数 37 → 49。

### 新增

- **浏览器控制（12 个工具）**：基于 CDP 零依赖驱动网关自带的 Edge/Chrome——独立持久配置（登录态保留、窗口可见可人工接管），页面读取（元素引用编号）、按编号/选择器/文字点击与填表、按键、页面脚本、整页截图、等待条件、文件上传、下载跟踪。

## [1.1.3] - 2026-12-08

### 改进

- 面板增加 Star 引导；README 增加英文简介与演示 GIF。

## [1.1.2] - 2026-12-07

### 改进

- 项目更名为 **dsh-mcp-anywhere**（原 dsh-gateway / dshmcp 合并后的正式名）；README 加入面板与插件页截图（外网地址已打码）。

## [1.1.1] - 2026-12-07

### 新增

- **一键自更新**：面板「检查更新」发现新版后点「更新到 vX」即自动下载、替换、重启（更新脚本经 WMI 独立进程执行，下载带断点续传与字节数校验）。

## [1.1.0] - 2026-12-06

首个完整版本。工具数 27。

### 新增

- **桌面控制（15 个工具）**：截图、屏幕信息、鼠标移动/点击/拖拽/滚轮、文字输入、按键、窗口列表/聚焦、打开程序、进程列表/结束、剪贴板读写（基于 PowerShell + user32，零新增依赖）。
- 插件与网关服务合并为单个可分发包（`server/node_modules` 已打包，装好即用，无需 npm install）。
- 面板：连接者按 IP 分组、操作记录、工具开关、令牌管理、网关设置、开机自启。
- 工具按需展开（懒工具）默认开启。
