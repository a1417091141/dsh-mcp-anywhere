# 网关控制

启停对外暴露本机的 MCP 网关，并可自行设置 token。装好后，外部 MCP 客户端可以通过网络连接这台 Windows 电脑：读写文件、执行命令、把任务派给 DSH，还能做完整的桌面控制（看屏幕、动鼠标键盘、操作窗口和剪贴板、读取界面结构树），一共 63 个工具。DSH 自己的会话也会自动接入同一套工具。

仓库地址：https://github.com/a1417091141/dsh-mcp-anywhere

## 面板在哪

同一套管理面板有三个入口，功能完全一样：

- 会话窗口顶部的「MCP 开」按钮，点开向下弹出
- DSH「设置」页左侧导航里的「MCP 网关」
- 插件页里本插件的配置区（也就是本页下方）

## 截图

![MCP 网关设置面板](images/panel.png)

MCP 网关设置面板：运行状态、连接者、工具开关和版本更新都在这一页。

![DSH 插件页](images/plugin-page.png)

DSH 插件页里的插件介绍与管理面板，装好后直接在这里启动网关。

## 面板能做什么

- **状态**：网关是运行还是停止、监听端口、进程号、网关版本、工具总数、已运行时长、当前 token（脱敏显示，点复制时复制的是完整 token）
- **启动 / 停止 / 重启网关**：网关是独立进程，关掉 DSH 窗口也不会跟着退出；停止时会等端口完全释放再返回
- **对外地址**：本机地址（`127.0.0.1`）和外网地址（公网 IP 自动探测，也可以在设置里手填域名或固定 IP），每一行都能一键复制；点「自检外网连通」可以从公网侧探一次活，确认外面真的连得进来
- **访问 token**：输入任意新 token 保存（不能为空白），或点「随机生成」换一个 43 字符的强随机 token。保存后立即生效，不用重启网关；DSH 侧的接入配置会自动同步新 token，不用手动改任何文件
- **一键复制连接配置**：把地址和 token 拼成现成的客户端配置，复制后直接粘贴到 MCP 客户端里就能用
- **连接者**：实时列出连进来的会话。同一个 IP 的多个会话合并成一行显示，行内汇总请求次数，并标注连接时间、最近活跃时间、最后调用的工具和客户端名。点「操作记录」能看这个 IP 最近 10 条操作的参数摘要和返回结果摘要（执行命令、删除、结束进程等危险操作会标红）。点「踢下线」会断开这个 IP 名下的全部会话——注意只是断开会话，不是封 IP，对方重新连接后可以再次进来。「清除记录」只清调用统计和历史，不影响在线连接
- **工具开关**：63 个工具可以逐个启用 / 禁用，立即对所有在线会话生效；被禁用的工具会从客户端的工具列表里直接消失。`shell`、`delete_path`、`kill_process`、`write_text`、`move_path`、`dsh_run`、`browser_eval`、`write_file_base64`、`download_url` 这几个高危工具在列表里标红显示
- **高危操作策略**：上面这几个高危工具可以统一管控，三档可选——全部允许（默认）；弹窗确认：每次调用先在 DSH 界面弹窗显示具体内容（命令原文、要写的文件等），点「允许执行」才真正执行，90 秒不批自动拒绝；全部禁止：直接拒绝执行。在网关设置里改，保存后立即对运行中的网关生效，不用重启
- **连接历史**：按客户端聚合的历史记录，包括首次连接、最近连接、总请求数和用过的所有 IP
- **安全日志**：token 错误的连接尝试会被记下来（时间、来源 IP），面板显示最近 30 条和总次数，方便发现公网扫描或爆破
- **完整日志**：所有操作还有一份完整记录追加保存在状态目录的 `calls-full-log.jsonl` 里，面板能看它的大小、在面板里直接翻看最近 150 条（中文工具名、本地时间、参数与结果摘要，不用再对着原始 JSON 文件猜）、在本机打开原文件、或者清空
- **网关设置**：端口、监听地址、命令超时、单次回传上限、公网地址、网关目录、开机自启。另有**浏览器设置**：默认浏览器（自动列出本机已安装的 Chromium 浏览器）、无头模式、每次新开浏览器。受控浏览器始终使用网关自己的配置目录（状态目录下的 browser-profile），从不读写用户日常浏览器的配置文件，因此不影响其登录态、也不需要用户关闭浏览器；缺失的浏览器或启动失败会直接给出原因，而不是猜测。浏览器设置保存后需重启网关生效。改端口或监听地址后，需要重启网关才生效，面板里有提示

## 工具一览（63 个）

- **文件与系统**：sys_info（系统信息）、list_dir（列目录）、read_text（读文件）、write_text（写文件）、read_file_base64 / write_file_base64（按字节分片读写二进制文件，可偏移续传、写完校验 SHA256）、download_url（让电脑直接下载一个网址到指定路径，流式写入并校验 SHA256，传大文件最快）、stat_path（路径信息）、search_text（全文搜索）、find_files（按名找文件）、file_hash（文件哈希）、zip_compress / zip_extract（压缩 / 解压）、move_path（移动重命名）、copy_path（复制）、delete_path（删除）、shell（执行命令；background=true 时立即返回任务号，适合超过一分钟的安装、构建、下载）、job_status / job_kill（查看后台任务输出与退出码、结束后台任务）
- **DSH 联动**：dsh_run（把一个任务派给本机 DSH 并拿回结果）、dsh_sessions（列出 DSH 会话）
- **桌面控制**：screen_info（屏幕信息）、screenshot（截屏，可截指定区域，支持 scale 按比例缩放与 JPEG 输出，远程调用更省流量）、screenshot_window（截单个窗口，同样支持缩放与 JPEG）、find_on_screen（在屏幕上找文字，OCR 会先放大截图再识别，并返回行级与词级坐标）、find_color（在屏幕上找指定颜色）、find_image（在屏幕上找参考图片，模板匹配）、ui_tree（读取窗口的界面结构树，返回控件名和可点击坐标）、mouse_move / mouse_click / mouse_drag / mouse_scroll（鼠标）、type_text（输入文字）、key_press（按键）、list_windows（窗口列表）、focus_window（聚焦窗口）、window_control（最小化 / 最大化 / 移动 / 关闭窗口）、open_app（打开程序或网址）、list_processes（进程列表）、kill_process（结束进程）、clipboard_get / clipboard_set（读写剪贴板）、notify（弹一条系统通知）、wait（等待若干毫秒）

- **浏览器控制**：browser_launch（启动网关自带的 Edge/Chrome：独立持久配置，登录态可保留，窗口可见、用户随时可人工接管）、browser_pages（多标签管理）、browser_navigate（打开网址、前进、后退、刷新）、browser_read（读页面正文与可交互元素，带引用编号）、browser_click / browser_fill（按引用编号、CSS 选择器或可见文字点击与填表）、browser_keys（发送按键与快捷键）、browser_eval（在页面里执行 JavaScript）、browser_screenshot（页面截图，可整页）、browser_wait（等元素出现、文字出现、网址变化或加载完成）、browser_upload（通过文件框上传）、browser_downloads（查看与等待下载）、browser_pdf（把页面导出成 PDF）、browser_network（看最近的网络请求：状态码、耗时、失败项）、browser_cookies（查看站点 Cookie）、browser_hover（把鼠标悬停到元素上）、browser_drag（把元素拖到另一个元素或坐标）、browser_emulate（模拟移动端视口、触摸与 UA）。browser_read / browser_click / browser_fill 支持 iframe 内的元素（包括跨域 iframe）。browser_launch 可传 context 名字开一个隔离上下文：Cookie、存储与标签页与默认上下文完全分开，多个任务并行操作互不干扰，用完可在 browser_pages 里关掉。它控制的是独立配置的浏览器，不是你日常用的那个——Chromium 禁止调试端口接管默认配置，任何工具都绕不过去。

另外还有一个 `gateway_tools`，是按需展开模式的展开入口，不算在 63 个里面（见下）。

## DSH 自己也能用

插件启用后，DSH 的桌面会话会自动带上这 63 个工具（名字带 `mcp__gateway__` 前缀），不需要再单独给 DSH 配 MCP 客户端；token 在面板里改掉后会自动同步过去。注意 `dsh_run` 派出的无头会话不加载这些工具，只有桌面 GUI 会话才有。

**工具按需展开（默认开启）**：新的 MCP 会话一开始只露出 `gateway_tools` 一个入口，模型调用它之后才按需展开其余工具的定义。这样每一步不用把 63 个工具的定义全带上，省上下文。这个行为是写死的默认，不在面板里提供开关。

## 给 agent 用的工具

面板的同一套操作也开放给 agent，共 3 个：`gateway_status`（看状态）、`gateway_control`（启停 / 重启）、`gateway_set_token`（设置 token）。它们和面板共用同一个后端服务，所以面板上看到的状态和工具调用的结果永远一致，不会互相打架。

## 文件在哪

运行状态都放在状态目录里，不写进插件安装目录：

| 内容 | 路径 |
|---|---|
| 状态目录 | `%USERPROFILE%\.dsh\dsh-mcp-anywhere\` |
| 令牌 | 状态目录下的 `token.txt` |
| 面板设置 | 状态目录下的 `settings.json` |
| 网关进程号 | 状态目录下的 `gateway.pid` |
| 调用统计 | 状态目录下的 `calls-log.json` |
| 完整操作日志 | 状态目录下的 `calls-full-log.jsonl` |
| 被禁用的工具 | 状态目录下的 `disabled-tools.json` |
| 认证失败记录 | 状态目录下的 `auth-fails.json` |
| 网关程序 | 插件包内的 `server\` 文件夹 |

## 注意事项

- 网关走的是明文 HTTP。拿到 token 的人等于拿到这台电脑的完整控制权（文件、命令、屏幕、键鼠都能操作），所以 token 只发给完全可信的人，绝对不要公开；不用的时候把网关停掉；公网长期使用建议在前面套一层 HTTPS 反向代理，或者改走 Tailscale / Cloudflare Tunnel，不要裸奔端口。
- 面板通过页面同源的 `/gateway-control` 路由和宿主通信；如果某个构建把界面从 `file://` 加载，就没有这条路由，那种情况下只有 agent 工具可用。
- 桌面控制类工具需要电脑处于解锁状态；锁屏时截图和键鼠会失败，但文件和命令类工具不受影响。
