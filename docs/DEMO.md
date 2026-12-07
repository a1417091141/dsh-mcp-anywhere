# 工具使用演示

![工具使用演示：桌面打字 → 浏览器自动化 → 回到 DSH](images/tools-demo.gif)


本文是一次**真实运行**的完整演示：在本机另起一个隔离的网关实例（端口 8911、临时状态目录、临时工作目录、浏览器无头模式），用一个标准的 MCP 客户端依次调用各类工具，下面的返回内容均为实测输出（过长处做了截断标注），没有 mock、没有摆拍。演示结束后实例已关闭、临时目录已清理，不影响日常使用的网关。

- 演示代码：v1.4.0 发布前的最终代码（演示时版本号尚未更新，握手返回的仍是 1.3.1）
- 客户端流程：`initialize` 握手 → 调用 `gateway_tools` 展开工具 → 逐个调用工具
- 工具总数：57 个工作工具 + 1 个展开入口 `gateway_tools`

---

## 0. 连接与展开工具

新的 MCP 会话默认只露出一个展开入口，调用一次后其余 57 个工具才进入工具表（省上下文）：

```json
// initialize 返回
{ "protocolVersion": "2025-03-26",
  "serverInfo": { "name": "dsh-mcp-anywhere", "version": "1.3.1" } }

// 调用 gateway_tools 后
{ "revealed": 57, "tools": [ { "name": "sys_info", "description": "..." }, ... ] }
```

## 1. 文件操作

```json
// write_text { "path": "notes/hello.txt", "content": "Hello from the dsh-mcp-anywhere demo.\n..." }
{ "path": "E:\\...\\work\\notes\\hello.txt", "bytes": 86, "mode": "overwrite" }

// read_text { "path": "notes/hello.txt" }
{ "bytes": 86, "lines": [
  { "line": 1, "text": "Hello from the dsh-mcp-anywhere demo." },
  { "line": 2, "text": "Line two: the gateway can read and write files." } ] }

// search_text { "pattern": "gateway", "path": "notes" }
{ "filesScanned": 1, "count": 1, "matches": [
  { "path": "notes/hello.txt", "line": 2, "text": "Line two: the gateway can read and write files." } ] }

// file_hash { "path": "notes/hello.txt" }
{ "algorithm": "sha256", "hash": "8d8684f4bf6c78e45a6f61a69b2027bbdc5d6e6c438524d6d9272d631df388f7", "bytes": 86 }

// zip_compress { "path": "notes", "destination": "notes.zip" }
{ "path": "notes.zip", "bytes": 207 }
```

同类工具还有：`list_dir`（列目录）、`stat_path`（路径信息）、`find_files`（按名找文件）、`copy_path` / `move_path` / `delete_path`、`zip_extract`（解压）。

## 2. 执行命令

```json
// shell { "command": "echo demo-shell-ok && dir notes" }
{ "exitCode": 0, "stdout": "demo-shell-ok \r\n ... hello.txt ...", "timedOut": false, "shell": "cmd" }
```

`shell` 是高危工具，受面板「高危操作」策略管控（见第 5 节）。

## 3. 桌面截图（体积对比）

同一个画面、同一时刻的两次调用：

| 调用 | 参数 | 尺寸 | 体积 |
|---|---|---|---|
| `screenshot` | 默认（PNG，最宽 1600） | 1600×900 | 740,121 字节 |
| `screenshot` | `scale: 0.5, format: "jpeg", quality: 80` | 800×450 | 58,149 字节 |

远程调用时用缩放 + JPEG，体积能小一个数量级。桌面类其他工具：`screen_info`、`screenshot_window`（截单个窗口，同样支持缩放/JPEG）、`find_on_screen`（OCR 找字，返回行/词坐标）、`find_color`（找色）、`find_image`（找图）、`ui_tree`（界面结构树）、`mouse_move / mouse_click / mouse_drag / mouse_scroll`、`type_text`、`key_press`、`list_windows / focus_window / window_control`、`open_app`、`list_processes / kill_process`、`clipboard_get / clipboard_set`、`notify`、`wait`。

调用示例（非本次实测）：

```json
// 在屏幕上找到「确定」两个字并点击它的中心
find_on_screen { "text": "确定" }            // -> { "matches": [ { "x": 512, "y": 380, ... } ] }
mouse_click   { "x": 512, "y": 380 }
type_text     { "text": "要输入的内容" }
key_press     { "keys": "ctrl+s" }
```

## 4. 浏览器自动化

网关自带一个受控浏览器（独立持久配置，登录态可保留；本次演示为无头模式，自动选中了本机的 QQ 浏览器）：

```json
// browser_launch {}
{ "running": true,
  "mode": { "browser": "qq", "headless": true, "fresh": false, "profile": "gateway" },
  "browser": "D:\\Tencent\\QQBrowser\\QQBrowser.exe", "port": 19333 }

// browser_navigate { "url": "https://example.com" }
{ "url": "https://example.com/", "title": "Example Domain" }

// browser_read {} —— 正文 + 可交互元素（带引用编号 ref，后续点击/填表按编号操作）
{ "url": "https://example.com/", "title": "Example Domain",
  "elements": [ { "ref": "e1", "tag": "a", "name": "Learn more", "at": [293, 592] } ],
  "text": "该域名仅用于文档示例，无需获得许可。..." }

// browser_network { "limit": 5 } —— 最近的网络请求：状态码、类型、耗时都有
{ "inFlight": 0, "total": 14, "entries": [
  { "method": "GET", "url": "data:image/png;base64,...", "type": "Image", "status": 200, "durationMs": 0 } ] }

// browser_pages {} —— 标签页与隔离上下文
{ "context": "default",
  "contexts": [ { "name": "default", "active": true, "pages": 1 } ],
  "pages": [ { "n": 1, "current": true, "url": "https://example.com/", "title": "Example Domain" } ] }
```

调用示例（非本次实测）：

```json
browser_click  { "ref": "e1" }                                   // 点上面读到的链接
browser_fill   { "ref": "e3", "value": "关键词" }                  // 填表（支持 iframe 内的元素）
browser_wait   { "text": "加载完成" }                              // 等文字出现
browser_launch { "context": "work" }                             // 开一个隔离上下文：Cookie/存储与默认上下文完全分开
browser_pdf    { }                                               // 把当前页导出 PDF
browser_emulate{ "width": 390, "height": 844, "mobile": true }   // 模拟手机视口
```

浏览器类全部工具：`browser_launch`、`browser_pages`、`browser_navigate`（含前进/后退/刷新）、`browser_read`、`browser_click`、`browser_fill`、`browser_keys`、`browser_eval`、`browser_screenshot`、`browser_wait`、`browser_upload`、`browser_downloads`、`browser_pdf`、`browser_network`、`browser_cookies`、`browser_hover`、`browser_drag`、`browser_emulate`。

## 5. 高危操作弹窗确认（安全演示）

把网关的高危策略切到 `prompt` 后，再调用 `shell`，调用会先停住，机主在 DSH 面板里看到待批准项（工具名 + 具体内容）：

```json
// 待批准项（面板弹窗与网关 /calls 接口里是同一份数据）
{ "id": "1a0c8816-...", "tool": "shell", "detail": "echo approved-demo", "at": "2026-12-07T21:42:11.519Z" }
```

机主点「允许执行」后，被停住的调用才真正执行并返回结果：

```json
{ "exitCode": 0, "stdout": "approved-demo\r\n", "durationMs": 47, "command": "echo approved-demo" }
```

策略共三档，在面板「网关设置 → 高危操作」里切换、保存立即生效：**全部允许**（默认）/ **弹窗确认**（90 秒不批自动拒绝）/ **全部禁止**。受管控的工具：`shell`、`delete_path`、`write_text`、`move_path`、`kill_process`、`dsh_run`、`browser_eval`。

## 6. DSH 联动

```json
dsh_run      { "task": "把 README 里的工具数改成 57" }   // 把任务派给本机 DSH 的无头会话并拿回结果
dsh_sessions { }                                          // 列出 DSH 会话
```

DSH 桌面会话自身也会自动接入网关的全部工具（`mcp__gateway__` 前缀），不需要额外配置。

---

演示脚本的运行方式（可复现）：在任意目录起一个独立实例并用任意 MCP 客户端连接：

```powershell
$env:DSH_MCP_PORT='8911'; $env:DSH_MCP_STATE_DIR="$PWD\state"; $env:DSH_MCP_ROOT="$PWD\work"
$env:DSH_MCP_TOKEN='demo-token'; $env:DSH_MCP_BROWSER_HEADLESS='1'
node server\server.js
# 客户端连接 http://127.0.0.1:8911/mcp ，请求头 Authorization: Bearer demo-token
```
