# 独立运行说明（不用 DSH）

网关本体（`server.js`）不依赖 DSH 也能单独运行：没有管理面板，但文件、命令、桌面控制、浏览器控制这些工具照常可用。适合想把网关装在服务器、工控机或另一台电脑上长期挂着的场景。代价是运行环境要自己配：插件模式下网关借的是 DSH 内嵌的 Node.js，独立运行时得自己装一个。

## 与插件模式的区别

| | 插件模式 | 独立运行 |
|---|---|---|
| 运行时 | 借 DSH 内嵌的 Node | 自己安装 Node.js |
| 启停 | 面板点按钮 | 自己运行命令 / 计划任务 |
| 管理面板 | 有 | 无（改配置靠环境变量） |
| 令牌 | 面板查看修改、自动同步给 DSH | 看状态目录的 `token.txt` |
| `dsh_run` / `dsh_sessions` | 可用 | 不可用（这两个工具就是驱动 DSH 的） |
| 更新 | 面板一键更新 | 自己下载新包替换 |

## 第一步：安装 Node.js

1. 到 [nodejs.org](https://nodejs.org/) 下载 **LTS 版**（20 或更高），一路默认安装。
2. 打开一个新的命令提示符或 PowerShell，运行 `node -v`，能显示版本号（如 `v22.x.x`）即安装成功。

## 第二步：拿到网关代码

任选一种：

1. **Release 包（推荐）**：到 [Releases](https://github.com/a1417091141/dsh-mcp-anywhere/releases) 下载最新版 `dsh-mcp-anywhere-X.Y.Z.tgz`，解压到任意目录（例如 `C:\dsh-mcp-anywhere`）。依赖已经打包在 `node_modules` 里，不用再装任何东西。
2. **Git 克隆**：`git clone https://github.com/a1417091141/dsh-mcp-anywhere.git`，然后在根目录执行一次 `npm install`（只有这个方式需要装依赖，一共 3 个包）。

## 第三步：配置（环境变量）

独立运行没有面板，所有配置都通过环境变量给。全部可选项如下，不设就用默认值：

| 变量 | 默认 | 说明 |
|---|---|---|
| `DSH_MCP_PORT` | 8787 | 监听端口 |
| `DSH_MCP_HOST` | 127.0.0.1 | 绑定地址。直接 `node server.js` 启动时 v1.6.3 起默认只听本机（走 Cloudflare Tunnel / 反向代理用默认即可）；**局域网或公网直接用 IP 访问必须设为 0.0.0.0**。`start-gateway.bat` 顶部配置区已写明 0.0.0.0 |
| `DSH_MCP_TOKEN` | 自动生成 | 指定令牌；不设则首次启动时生成并写入状态目录的 `token.txt` |
| `DSH_MCP_STATE_DIR` | `%USERPROFILE%\.dsh\dsh-mcp-anywhere` | 状态目录（令牌、日志、pid 都放这里） |
| `DSH_MCP_ROOT` | 用户主目录 | 文件与命令工具的工作根目录，相对路径以它为基准 |
| `DSH_MCP_DANGER_POLICY` | allow | 高危操作策略：`allow` 全部允许 / `prompt` 弹窗确认 / `deny` 全部禁止。注意独立运行没有面板，`prompt` 时没有地方点批准、调用会等到超时被拒，远程使用请用 `allow` 或 `deny` |
| `DSH_MCP_TIMEOUT_MS` | 120000 | 单次命令/任务超时（毫秒） |
| `DSH_MCP_MAX_BYTES` | 1048576 | 单次回传上限（字节），超出截断 |
| `DSH_MCP_AUTH_MAX_FAILS` | 10 | 同一地址在窗口期内令牌错误多少次后封禁 |
| `DSH_MCP_AUTH_WINDOW_MS` | 600000 | 统计令牌错误的窗口（毫秒） |
| `DSH_MCP_AUTH_BLOCK_MS` | 900000 | 封禁时长（毫秒）；本机直连从不封禁 |
| `DSH_MCP_BROWSER_HEADLESS` | 不设 | 设为 `1` 时浏览器工具无头运行（不显示窗口） |

推荐把配置写成一个启动脚本，双击就能跑。在网关目录里新建 `run-gateway.cmd`：

```bat
@echo off
cd /d %~dp0
set DSH_MCP_PORT=8787
set DSH_MCP_ROOT=C:\
set DSH_MCP_DANGER_POLICY=allow
node server.js
pause
```

（`cd /d %~dp0` 让脚本从自己所在目录启动，`server.js` 和 `node_modules` 都在这里。）

## 第四步：启动与连接

1. 双击 `run-gateway.cmd`（或在网关目录里执行 `node server.js`），窗口里会打印监听地址和令牌提示，**不要关这个窗口**，关掉网关就停了（后台常驻见下一步）。
2. 探活：浏览器打开 `http://127.0.0.1:8787/health`，能看到 `ok` 和版本号即启动成功（不带令牌只回这两项）。
3. 令牌在状态目录的 `token.txt` 里（默认 `%USERPROFILE%\.dsh\dsh-mcp-anywhere\token.txt`），首次启动自动生成。
4. 客户端配置（任何支持 Streamable HTTP 的 MCP 客户端通用）：

```json
{
  "mcpServers": {
    "local-dsh": {
      "type": "http",
      "url": "http://127.0.0.1:8787/mcp",
      "headers": { "Authorization": "Bearer <把 token.txt 里的令牌填这里>" }
    }
  }
}
```

局域网或公网访问时把 `127.0.0.1` 换成这台电脑的 IP 或域名（并确认 `DSH_MCP_HOST=0.0.0.0`，否则网关只听本机），放行 Windows 防火墙的对应端口（入站规则），公网还要在路由器做端口转发。

## 第五步（可选）：后台常驻与开机自启

- **仓库自带脚本**：以管理员身份打开 PowerShell，在网关目录执行 `powershell -ExecutionPolicy Bypass -File start-gateway.ps1`，它会后台启动网关并自动放行防火墙端口。
- **任务计划程序**：想开机就自动跑，用 Windows 自带的「任务计划程序」建一个任务：触发器选「计算机启动时」或「登录时」；操作选「启动程序」，程序填 Node 的完整路径（命令提示符里 `where node` 可查，一般是 `C:\Program Files\nodejs\node.exe`），参数填 `server.js`，「起始于」填网关目录。环境变量可以在任务里没法直接设，改在 `run-gateway.cmd` 里写好、让任务去运行这个 cmd 即可。

停止：前台运行的按 `Ctrl+C` 或关窗口；后台运行的在任务管理器里结束对应的 `node.exe` 进程（状态目录的 `gateway.pid` 里有进程号可对照）。

## 注意事项

- **仅限 Windows**：桌面控制（截图、键鼠、窗口）依赖 Windows API；且电脑锁屏时桌面类工具不可用，文件与命令类工具不受影响。
- **浏览器工具**需要本机装有 Edge 或 Chrome 等 Chromium 内核浏览器（Edge 是 Windows 自带的，一般不用额外装）。
- **安全**：拿到令牌的人等于拿到这台电脑的完整控制权。默认是明文 HTTP，公网使用请在前面套一层 HTTPS 反向代理，或只绑 `127.0.0.1` 再走 Cloudflare Tunnel / Tailscale，不要裸奔公网端口。更多说明见上级目录 README 的「安全警告」一节。
- 端口被占用（多半是已经有一个网关在跑）：换一个 `DSH_MCP_PORT` 再启动。
- 客户端连上返回 401：令牌不对，对照 `token.txt` 里的当前令牌改客户端配置。
