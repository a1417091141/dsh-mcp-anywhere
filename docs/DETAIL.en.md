# Gateway control

Starts, stops and re-keys the public MCP gateway that exposes this machine. External MCP clients can then work with this Windows PC over the network — files, shell commands, tasks delegated to DSH, and full desktop control (screen, mouse, keyboard, windows, clipboard, UI tree) — 62 tools in total. DSH's own sessions get the same tools automatically.

Repository: https://github.com/a1417091141/dsh-mcp-anywhere

## Where it lives

The same management panel appears in three places:

- The **MCP** chip in the session header (click to open the popover)
- The **MCP Gateway** section in DSH's Settings page
- This plugin's configuration section on the Plugins page

## Screenshots

![MCP gateway settings panel](images/panel.png)

The MCP gateway panel: status, connections, tool toggles and version updates in one place.

![DSH plugin page](images/plugin-page.png)

The plugin's intro and panel on the DSH Plugins page, where the gateway is started.

## What it does

- **Status** — running or stopped, the listening port, the process id, the gateway version, the tool count, uptime, and the current token (masked; copying copies the full value).
- **Start / Stop / Restart gateway** — the gateway runs detached and outlives the DSH window; stopping waits for the port to be released.
- **Addresses** — the loopback address and the public address (auto-detected, or set manually in the settings), each with one-click copy, plus a public-reachability self-check.
- **Bearer token** — paste a replacement and press **Save token**, or press **Generate new token** for a random 43-character one. Saving applies immediately, no gateway restart needed, and DSH's own bridge configuration is re-synced automatically. An empty token is refused.
- **Copy connection config** — address plus token as a ready-to-paste MCP client configuration.
- **Connections** — live sessions, grouped by IP (one row per IP, however many sessions it holds), with request counts, connect/last-seen times, the last tool called, and the client name. **Operation log** shows the IP's 10 most recent calls with parameter and result summaries (dangerous calls are marked red). **Kick** disconnects every session of that IP — it is not an IP ban; the client can reconnect. **Clear records** wipes call statistics only, never live sessions.
- **Tool toggles** — each of the 62 tools can be enabled or disabled, effective immediately for all sessions; disabled tools disappear from clients' tool lists. High-risk tools (`shell`, `delete_path`, `kill_process`, `write_text`, `move_path`, `dsh_run`, `browser_eval`, `write_file_base64`, `download_url`) are shown in red.
- **High-risk policy** — those tools can also be gated as a group: allow all (default), prompt (each call pops up a dialog in DSH showing exactly what it wants to do; it runs only after the owner clicks Allow, and auto-denies after 90 seconds), or deny outright. Set in the panel; applies to the running gateway immediately.
- **Connection history** — per-client aggregates: first/last seen, total requests, all IPs used.
- **Security log** — failed-authentication attempts (time and source IP), the latest 30 plus a total count.
- **Full log** — every call is also appended to `calls-full-log.jsonl` in the state directory; the panel shows its size, can browse the latest 150 entries in place (localized tool names, local times, parameter and result summaries), open the raw file, or clear it.
- **Gateway settings** — port, bind address, command timeout, max response bytes, public address, gateway directory, start-on-boot. Port and bind changes need a gateway restart to take effect.

## Tools (62)

- **Files & system**: sys_info, list_dir, read_text, write_text, read_file_base64 / write_file_base64 (chunked binary read/write with offsets and whole-file SHA256), download_url (stream a URL straight to a file on the PC with SHA256 check), stat_path, search_text, find_files, file_hash, zip_compress, zip_extract, move_path, copy_path, delete_path, shell (background: true returns a jobId at once), job_status, job_kill
- **DSH**: dsh_run, dsh_sessions
- **Desktop**: screen_info, screenshot (supports scale factor and JPEG output for much smaller remote transfers), screenshot_window (same options), find_on_screen, ui_tree, mouse_move, mouse_click, mouse_drag, mouse_scroll, type_text, key_press, list_windows, focus_window, window_control, open_app, list_processes, kill_process, clipboard_get, clipboard_set, notify, wait

- **Browser**: browser_launch, browser_pages, browser_navigate, browser_read, browser_click, browser_fill, browser_keys, browser_eval, browser_screenshot, browser_wait, browser_upload, browser_downloads, browser_pdf, browser_network, browser_cookies, browser_hover, browser_drag, browser_emulate — reading, clicking and filling also work inside iframes (including cross-origin ones), and browser_launch accepts a context name for an isolated context (separate cookies, storage and tabs) so parallel tasks do not disturb each other. Drives the gateway's own Edge/Chrome over CDP with a persistent profile: logins survive restarts and the window stays visible so the user can take over or sign in manually. It cannot drive your everyday browser profile; Chromium reserves that.

Plus `gateway_tools`, the on-demand expansion entry (not counted above): on-demand tool loading is on by default, so a new MCP session first exposes only that one entry and the model expands the rest on demand, saving context. There is no panel switch for it.

The same operations are available to the agent as `gateway_status`, `gateway_control` and `gateway_set_token`, backed by one shared service, so the panel and the tools cannot disagree.

## Where things live

| Item | Path |
|---|---|
| State directory | `%USERPROFILE%\.dsh\dsh-mcp-anywhere\` |
| Token | `token.txt` in the state directory |
| Panel settings | `settings.json` in the state directory |
| Gateway process id | `gateway.pid` in the state directory |
| Call statistics | `calls-log.json` in the state directory |
| Full operation log | `calls-full-log.jsonl` in the state directory |
| Gateway program | the `server\` folder inside this plugin package |

## Limitations

- The panel talks to the host over the page's own origin at `/gateway-control`; a build that loads the UI from `file://` has no such route, and only the agent tools work there.
- The gateway listens on plain HTTP. Anyone holding the token has full control of this machine — share it only with people you fully trust, stop the gateway when unused, and prefer an HTTPS reverse proxy or a tunnel (Tailscale / Cloudflare Tunnel) for long-term public exposure.
- Desktop tools need the screen unlocked; file and shell tools work while locked.
- Headless sessions started through `dsh_run` do not load the `mcp__gateway__` tools; only desktop GUI sessions do.
