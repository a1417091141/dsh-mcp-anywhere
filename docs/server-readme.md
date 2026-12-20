# dsh-mcp-anywhere（服务本体）

把本机暴露成可通过网络连接的 MCP 服务：**获取数据（读文件、列目录、搜索）+ 修改内容（写文件、移动、复制、删除、压缩解压）+ 执行命令 + 桌面控制（截图、键鼠、窗口、界面结构树）**。驱动本机 DSH 的 `dsh_run` 是可选加分项，不依赖本机模型也能正常工作。

- MCP 端点：`POST http://<本机地址>:8787/mcp`（Streamable HTTP，会话制）
- 鉴权：所有请求都要带 `Authorization: Bearer <token>`，没有本机免鉴权例外
- 工具：37 个，外加按需展开模式的展开入口 `gateway_tools`（细节见上级目录的 README）

## 接口一览

| 接口 | 鉴权 | 说明 |
|---|---|---|
| `GET /health` | 否 | 探活：不带令牌只回 `{ok, version}`；带正确令牌才回根目录、令牌来源、工具列表、运行时长等详情 |
| `POST /mcp` | Bearer | MCP 主通道（initialize 建会话，后续请求带 `mcp-session-id`） |
| `GET /calls` | Bearer | 连接者、会话、调用统计、工具开关、安全日志、完整日志大小 |
| `DELETE /calls` | Bearer | 清空调用记录（不影响在线会话） |
| `DELETE /sessions/:id` | Bearer | 踢下线：断开单个会话，不是封 IP |
| `POST /tools/toggle` | Bearer | 启用 / 禁用单个工具 |
| `POST /tools/lazy` | Bearer | 开关工具按需展开（默认开） |
| `GET /full-log`、`DELETE /full-log`、`POST /full-log/open` | Bearer | 完整操作日志的查看 / 清空 / 在本机打开 |

## 启动 / 停止

一般由 DSH 插件负责启停，不用手动管。手动调试时：

```bash
node server.js                     # 前台运行
powershell -File start-gateway.ps1 # 后台运行 + 放行防火墙（需管理员）
```

首次启动自动生成 token（43 字符强随机），保存在状态目录的 `token.txt` 里；`GET /health` 可用来探活。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `DSH_MCP_PORT` | 8787 | 监听端口 |
| `DSH_MCP_HOST` | 127.0.0.1 | 绑定地址（v1.6.3 起默认只听本机回环，同时听 ::1）；走隧道 / 反向代理保持默认即可。**直接用 IP 访问（局域网或公网 IP:端口）必须设为 0.0.0.0** |
| `DSH_MCP_MAX_SESSIONS` | 32 | 同时在线的 MCP 会话上限；满了新连接会挤掉最久没活动的会话 |
| `DSH_MCP_SESSION_IDLE_MS` | 1800000 | 会话空闲多久后回收（毫秒） |
| `DSH_MCP_TOKEN` | 自动生成 | 覆盖 token |
| `DSH_MCP_ROOT` | 用户主目录 | 相对路径与命令的基准目录 |
| `DSH_MCP_TIMEOUT_MS` | 120000 | 单次命令/任务超时 |
| `DSH_MCP_MAX_BYTES` | 1048576 | 单次回传上限，超出截断并标记 |
| `DSH_MCP_AUTH_MAX_FAILS` | 10 | 同一地址在窗口期内令牌错误多少次后封禁 |
| `DSH_MCP_AUTH_WINDOW_MS` | 600000 | 统计令牌错误的窗口（毫秒） |
| `DSH_MCP_AUTH_BLOCK_MS` | 900000 | 封禁时长（毫秒）；本机直连从不封禁 |
| `DSH_MCP_DSH_EXE` | 按宿主进程推导 | 驱动 DSH 用，一般不用设 |
| `DSH_MCP_DSH_PROFILE` | headless | 驱动 DSH 用 |

## 状态目录

运行状态都放在 `%USERPROFILE%\.dsh\dsh-mcp-anywhere\`，不写进安装目录：

- `token.txt`：当前令牌
- `settings.json`：面板里改的网关设置
- `gateway.pid`：网关进程号
- `calls-log.json`：调用统计与连接者聚合
- `calls-full-log.jsonl`：完整操作日志（一行一条）
- `disabled-tools.json`：被手动禁用的工具
- `auth-fails.json`：认证失败记录（安全日志，上限 300 条）
- `lazy-tools.json`：工具按需展开开关

路径同时接受 `E:\py\x`、`/e/py/x` 与相对 root 的写法。返回值里的路径统一转成相对 root 的斜杠形式，换机器接入也不会因盘符不同错位。

## 客户端配置

```json
{
  "mcpServers": {
    "local-dsh": {
      "type": "http",
      "url": "http://203.0.113.10:8787/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

（`203.0.113.10` 是文档示例地址，换成你自己的公网 IP 或域名。）

支持 Streamable HTTP 的客户端（Claude Desktop、Cursor、自写 SDK）直接填这段；旧版只支持 SSE 的客户端需要网关加一层 SSE 适配。

## 安全边界（必读）

这是一个**远程代码执行**入口：拿到 token 的人可以在本机执行任意命令、读写删除任意文件，等同于整台机器的权限。

- 默认是**明文 HTTP**：token 与文件内容在链路上不加密。公网使用时建议在前面放 Caddy/nginx 加 TLS，或只绑回环地址 + Cloudflare Tunnel / Tailscale，不直接开公网端口。
- token 只保存在状态目录里，不要写进代码仓库、截图或公开文档。
- 换 token：删掉 `token.txt` 后重启，或启动前设 `DSH_MCP_TOKEN`；通过插件面板换的话，DSH 侧的接入配置会自动同步。

## 驱动 DSH（可选）

`dsh_run` 走 `headless` profile。若报 `MISSING_CREDENTIAL` 或 `UNKNOWN_MODEL`，说明该 profile 的 provider 配置变了，需要对齐 `~/.dsh/profiles/desktop/cordis.patch.yml` 里的相应块。不修也不影响文件读写、命令执行与桌面控制。
