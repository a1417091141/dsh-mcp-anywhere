# dsh-mcp-anywhere：DSH 远程控制网关插件

给 DeepSeek Harness（DSH）用的插件 + MCP 网关服务。装好后，外部 MCP 客户端可以通过网络连接这台 Windows 电脑：读写文件、执行命令、派活给 DSH，另外还有完整的桌面控制和真实浏览器自动化（读页面、点元素、填表单、执行脚本）（看屏幕、动鼠标键盘、操作窗口和剪贴板、读界面结构树），共 57 个工具。

仓库地址：https://github.com/a1417091141/dsh-mcp-anywhere

![演示 / Demo](docs/images/demo.gif)

**English** — Turn a Windows PC into a network MCP server for DeepSeek Harness (DSH): files, shell, full desktop control, real browser automation and DSH task delegation behind a bearer token — 57 tools, managed from a built-in panel with connection history, per-tool toggles, security logs and one-click self-update. Works with any MCP client, not just DSH. Full English documentation: [docs/DETAIL.en.md](docs/DETAIL.en.md).

## 包里有什么

- 插件本体（本文件夹根目录）：在 DSH 里启停网关、管理令牌、查看连接者，面板有三个入口（见下）
- `server/`：网关服务本体，依赖已经打包在 `server/node_modules` 里，不用再装任何东西
- 文档：[工具使用演示](docs/DEMO.md)（真实调用记录） · [开发日志](CHANGELOG.md) · [发布流程](docs/RELEASING.md)

## 环境要求

- Windows 10/11
- 已安装 DeepSeek Harness
- 桌面控制（截图/键鼠）需要电脑处于解锁状态；锁屏时只能用文件和命令类工具

## 安装

1. 把整个 `dsh-mcp-anywhere` 文件夹放到任意位置（路径随意，插件会自动找到自带的 `server`）
2. 打开 DeepSeek Harness：插件 → 添加插件 → 选择这个文件夹；也可以在这一页直接填 GitHub 仓库地址 `https://github.com/a1417091141/dsh-mcp-anywhere` 在线安装，网关服务用到的依赖会由 DSH 一并装好
3. 重启一次 DSH，在插件面板里点“启动网关”

令牌会自动生成，保存在 `%USERPROFILE%\.dsh\dsh-mcp-anywhere\token.txt`，也可以在插件面板里查看和修改。

## 截图

![MCP 网关设置面板](docs/images/panel.png)

MCP 网关设置面板：运行状态、连接者、工具开关和版本更新都在这一页。

![DSH 插件页](docs/images/plugin-page.png)

DSH 插件页里的插件介绍与管理面板，装好后直接在这里启动网关。

## 管理面板

同一套面板有三个入口，功能完全一样：

- 会话窗口顶部的「MCP 开」按钮，点开向下弹出
- DSH「设置」页左侧导航里的「MCP 网关」
- 插件页里本插件的设置区

面板里可以：

- 启动 / 停止 / 重启网关，查看运行状态和对外地址（本机 / 局域网 / 公网），一键自检外网连通
- 查看、修改、随机生成令牌，一键复制完整的连接配置
- 看「连接者」：谁连着、调了多少次、最近做了什么（同一 IP 的多个会话合并成一行显示，每个 IP 显示最近 10 条操作记录），可以把某个连接者踢下线（只是断开会话，不是封 IP，对方重连后还能进来）
- 逐个启用 / 禁用工具（比如不用桌面控制时把键鼠类工具关掉）
- 看连接历史、安全日志（令牌错误的连接尝试）和完整操作日志（可在面板里直接查看、本机打开或清空）
- 高危操作策略：执行命令、删除/写入/移动文件、结束进程、运行 DSH 任务、页面执行脚本这几类工具，可设为全部允许、每次弹窗确认（弹窗里显示具体内容，点允许才执行）或全部禁止
- 改网关设置：端口、监听地址、超时、回传上限、公网地址、网关目录、开机自启

## DSH 自己也能用这些工具

插件启用后，DSH 的桌面会话会自动接入网关的全部工具（名字带 `mcp__gateway__` 前缀），不用再单独配 MCP 客户端。令牌在面板里改掉后会自动同步，DSH 那边不用手动更新。

另外网关默认开启「工具按需展开」：新的 MCP 会话一开始只露出一个展开入口，模型需要时再按需展开其余工具的定义，省上下文（工具定义每一步都要占几千 token）。这个开关不放在面板里，默认一直开着。

## 客户端怎么连

- MCP 地址：`http://<这台电脑的公网 IP 或域名>:8787/mcp`
- 请求头：`Authorization: Bearer <令牌>`
- 只在局域网用就填内网 IP；要公网访问，需要在路由器上把 8787 端口转发到这台电脑，并放行 Windows 防火墙（以管理员身份运行一次 `server/start-gateway.ps1` 可自动放行）

## 工具清单（57 个）

- 文件与系统：sys_info、list_dir、read_text、write_text、stat_path、search_text、find_files、file_hash、zip_compress、zip_extract、move_path、copy_path、delete_path、shell
- DSH 联动：dsh_run、dsh_sessions
- 桌面控制：screen_info、screenshot、screenshot_window、find_on_screen（OCR 放大识别、词级坐标）、find_color（找色）、find_image（找图）、ui_tree、mouse_move、mouse_click、mouse_drag、mouse_scroll、type_text、key_press、list_windows、focus_window、window_control、open_app、list_processes、kill_process、clipboard_get、clipboard_set、notify、wait
- 浏览器控制：browser_launch、browser_pages、browser_navigate、browser_read、browser_click、browser_fill、browser_keys、browser_eval、browser_screenshot、browser_wait、browser_upload、browser_downloads、browser_pdf（导出 PDF）、browser_network（网络请求记录）、browser_cookies（查看 Cookie）、browser_hover（悬停）、browser_drag（拖拽）、browser_emulate（设备模拟）（网关自带的 Edge/Chrome，独立持久配置：登录态能保留、窗口可见、随时人工接管；控制不了你日常用的浏览器配置，这是 Chromium 的限制）

外加一个按需展开模式的展开入口 gateway_tools（不算在 57 个里）。

页面读取与点击、填表支持 iframe 内的元素（含跨域 iframe）。浏览器还支持命名的隔离上下文：browser_launch 传 context 名字即可开一个 Cookie 与存储完全隔离的上下文，多个任务并行操作互不干扰，默认上下文的登录态不受影响。截图工具（screenshot / screenshot_window）支持 scale 按比例缩放和 format=jpeg 输出，远程调用时体积能小近一个数量级。网关在 IPv4 之外还同时监听 IPv6，没有公网 IPv4 时可走 IPv6 直连。

浏览器控制可在面板的「浏览器设置」里调整：默认浏览器（自动检测本机已安装的 Chromium 浏览器：Edge、Chrome、Brave、Vivaldi、Opera、360、QQ 浏览器等）、无头模式、每次启动时新开浏览器、使用日常浏览器配置的副本（含登录态，复制时需日常浏览器关闭）。桌面控制走常驻助手进程，鼠标键盘不再每次现起进程，延迟大幅降低。

## 可选配置（环境变量）

- `DSH_MCP_PORT`：端口，默认 8787
- `DSH_MCP_ROOT`：文件和命令工具的工作根目录，默认是用户主目录
- `DSH_MCP_TOKEN`：指定令牌，不设则用令牌文件里的
- `DSH_MCP_DIR`：网关服务目录，默认是插件自带的 `server` 文件夹，一般不用改

## 安全警告（重要）

拿到令牌的人，等于拿到这台电脑的完整控制权：文件、命令、屏幕、鼠标键盘都能操作。所以：

- 令牌只发给完全可信的人，绝对不要公开发出来
- 不用的时候，在插件面板里把网关停掉
- 公网端口转发建议只在需要时开启；链路是明文 HTTP，有条件的话在前面套一层 HTTPS 反向代理或改走 Tailscale / Cloudflare Tunnel
- 担心令牌泄露时，把面板里的「高危操作」设为弹窗确认或全部禁止：最危险的几类操作会先经你本人批准（或直接拒绝），令牌被盗也动不了关键东西

## 常见问题

- 截图失败或黑屏：多半是屏幕锁了，解锁后重试
- 插件面板里网关目录不对：面板设置里可以改；或者删掉 `%USERPROFILE%\.dsh\dsh-mcp-anywhere\settings.json` 恢复默认
- DSH 会话里看不到 `mcp__gateway__` 工具：重启一次 DSH；还不行就检查插件是否启用
- DSH 装在非默认盘：网关由插件启动时会自动按宿主程序的位置定位 DSH，一般不用管
