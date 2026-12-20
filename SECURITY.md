# Security Policy

## What this project is

dsh-mcp-anywhere is a personal remote-control tool: it lets the owner drive their own Windows PC (files, shell, desktop, browser) from an MCP client. **The bearer token is full control of the machine.** Anyone holding it can do whatever the Windows account running the gateway can do. This is by design, not a vulnerability.

Keep the token private, keep the gateway on loopback behind a tunnel or reverse proxy when you can (the default since v1.6.3), and use the panel's high-risk policy (prompt / deny) if you are worried about token exposure.

## Supported versions

Only the latest release receives fixes.

| Version | Supported |
| ------- | --------- |
| 1.6.x (latest) | Yes |
| < 1.6 | No |

## Reporting a vulnerability

Please report security issues **privately** through GitHub's private vulnerability reporting:

1. Go to https://github.com/a1417091141/dsh-mcp-anywhere/security/advisories/new
2. Describe the issue, affected version, and steps to reproduce.

Do not open a public issue for security problems. You should get a first reply within a few days. Once a fix is released, the advisory is published with credit to the reporter unless you prefer otherwise.

In scope: ways to act on the machine **without** the token (auth bypass, token leakage, request smuggling through the tunnel path, etc.), and dependency vulnerabilities that are reachable in this project.

Out of scope: anything that requires already holding a valid token, since the token grants full control by design.

---

# 安全策略（中文）

本项目是个人远程控制工具：**令牌 = 这台电脑的完整控制权**，持有令牌即可执行网关所在 Windows 账户能做的一切，这是设计如此，不算漏洞。

发现不需要令牌就能操作电脑、令牌泄露等安全问题，请通过 GitHub 私密安全通告报告：https://github.com/a1417091141/dsh-mcp-anywhere/security/advisories/new ，不要公开提 issue。
