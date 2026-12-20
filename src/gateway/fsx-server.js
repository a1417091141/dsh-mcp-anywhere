import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import express from "express";
import { appendFileSync, createReadStream, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { appendFile, rename, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { APP } from "./config.js";
import { bearerAuth, clientAddress, createAuthLimiter, hasValidToken } from "./auth.js";
import { jobStatus, killJob, listJobs, runShell, startJob } from "./exec.js";
import { listSessions, probeDsh, runTask } from "./dsh.js";
import { copyPath, deletePath, downloadUrl, findFiles, listDir, movePath, readBase64, readText, searchTree, statPath, writeBase64, writeText } from "./fsops.js";
import { displayPath, toNativePath } from "./paths.js";
import { registerDesktopTools } from "./desktop.js";
import { registerBrowserTools } from "./browser.js";
import { showCursorIndicator } from "./cursor-indicator.js";

const TOOL_LOG_LIMIT = 200;

/** Tools the owner disabled in the panel. Shared by buildServer's call guard and createApp's persistence + toggle endpoint. */
const disabledTools = new Set();

/** Lazy tools: when on (the default), a new session sees only the gateway_tools entry until it reveals the rest. */
let lazyEnabled = true;

/** High-risk tools and the owner's policy for them (panel setting, applied
 * live via POST /danger-policy and at launch via env). "prompt" parks the
 * call in pendingApprovals until the owner decides in the panel. */
const DANGEROUS_TOOLS = new Set(["shell", "delete_path", "kill_process", "write_text", "move_path", "dsh_run", "browser_eval", "write_file_base64", "download_url"]);
let dangerPolicy = "allow"; // allow | prompt | deny
const pendingApprovals = new Map(); // id -> { id, tool, detail, at, timer, decide }
const APPROVAL_TIMEOUT_MS = 90000;

function summarizeArgs(name, args) {
  const cut = (v, n) => { const s = String(v == null ? "" : v); return s.length > (n || 180) ? s.slice(0, n || 180) + "…" : s; };
  try {
    const a = args || {};
    if (name === "shell") return cut(a.command, 300);
    if (name === "dsh_run") return cut(a.task, 300);
    if (name === "browser_eval") return cut(a.expression || a.code || JSON.stringify(a), 300);
    if (name === "kill_process") return cut("结束进程 " + (a.pid != null ? "pid " + a.pid : a.name || ""), 120);
    if (name === "move_path") return cut((a.from || "") + " -> " + (a.to || ""), 220);
    if (name === "write_text") { const body = String(a.content == null ? "" : a.content); return (a.path || "") + " | 写入 " + body.length + " 字符 | " + body.slice(0, 200).replace(/\r?\n/g, " "); }
    if (name === "write_file_base64") return cut((a.path || "") + " | 写入二进制 约 " + Math.floor(String(a.data || "").length * 3 / 4) + " 字节" + (a.offset != null ? " @偏移 " + a.offset : a.mode === "append" ? "（追加）" : ""), 220);
    if (name === "download_url") return cut((a.url ? String(a.url).split("?")[0] : "") + " -> " + (a.path || ""), 260);
    if (a.path) return cut(a.path, 220);
    return cut(JSON.stringify(a), 220);
  } catch { return ""; }
}

function listApprovals() {
  return [...pendingApprovals.values()].map(({ id, tool, detail, at }) => ({ id, tool, detail, at }));
}

/** Returns null when the call may proceed, else a failure result to return. */
function gateDangerous(name, args) {
  if (!DANGEROUS_TOOLS.has(name) || dangerPolicy === "allow") return Promise.resolve(null);
  if (dangerPolicy === "deny") return Promise.resolve(failure("高危操作「" + name + "」已被网关禁止（在面板的网关设置里可调整高危操作策略）。"));
  const id = randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (pendingApprovals.delete(id)) resolve(failure("高危操作「" + name + "」等待批准超时（90 秒），已自动拒绝。"));
    }, APPROVAL_TIMEOUT_MS);
    if (timer.unref) timer.unref();
    pendingApprovals.set(id, {
      id, tool: name, detail: summarizeArgs(name, args), at: new Date().toISOString(), timer,
      decide: (allow) => { clearTimeout(timer); pendingApprovals.delete(id); resolve(allow ? null : failure("高危操作「" + name + "」已被拒绝。")); },
    });
  });
}

function text(payload) {
  return { content: [{ type: "text", text: typeof payload === "string" ? payload : JSON.stringify(payload, null, 2) }] };
}

function failure(error) {
  return { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] };
}

/** Every tool declares all four MCP behaviour hints inline in its definition
 * (annotations: readOnlyHint, destructiveHint, idempotentHint, openWorldHint),
 * so hosts can decide when to ask the user first. registerTool refuses a tool
 * whose hints are missing, non-boolean or contradictory. */
export const TOOL_HINTS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"];

export function checkAnnotations(name, definition) {
  const a = definition && definition.annotations;
  if (!a || typeof a !== "object") throw new Error("tool " + name + ": missing annotations");
  for (const hint of TOOL_HINTS) {
    if (typeof a[hint] !== "boolean") throw new Error("tool " + name + ": annotations." + hint + " must be true or false");
  }
  if (a.readOnlyHint && a.destructiveHint) throw new Error("tool " + name + ": a read-only tool cannot be destructive");
}

export function buildServer(config) {
  const server = new McpServer({ name: APP.name, version: APP.version }, { instructions: "Session discipline: initialize once, then reuse the returned Mcp-Session-Id for every later call on this connection. Do not re-initialize per call: each initialize adds a new connector record on the host gateway panel. Sessions expire after 30 minutes idle; re-initialize only after a session error or expiry. Prefer batching related work into fewer, larger calls over many small probes." });
  const registered = [];
  const handles = {};
  const descriptions = {};
  const registerTool = (name, definition, handler) => {
    registered.push(name);
    descriptions[name] = definition.description || "";
    checkAnnotations(name, definition);
    handles[name] = server.registerTool(name, definition, async (...a) => {
      if (disabledTools.has(name)) return failure("工具 " + name + " 已被网关管理员禁用（在 MCP 面板里可重新启用）。");
      const gate = await gateDangerous(name, a[0]);
      if (gate) return gate;
      return handler(...a);
    });
    return handles[name];
  };
  const resolve = (p) => toNativePath(p, config.root);
  const show = (p) => displayPath(p, config.root);

  registerTool(
    "sys_info",
    {
      title: "System info",
      annotations: { title: "System info", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Report host, root directory, DSH launcher availability and this gateway's settings. Runs the DSH command line once with --help (result cached briefly) to check the launcher.",
      inputSchema: {},
    },
    async () => {
      const dsh = await probeDsh(config);
      return text({
        root: config.root,
        platform: process.platform,
        node: process.version,
        dsh,
        dshProfile: config.dshProfile,
        timeoutMs: config.timeoutMs,
        maxBytes: config.maxBytes,
      });
    },
  );

  registerTool(
    "list_dir",
    {
      title: "List directory",
      annotations: { title: "List directory", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "List files and directories. Relative paths resolve against the configured root.",
      inputSchema: {
        path: z.string().describe("Directory path"),
        recursive: z.boolean().optional().describe("Walk subdirectories (skips node_modules and .git)"),
        maxEntries: z.number().int().min(1).max(10000).optional(),
      },
    },
    async ({ path, recursive, maxEntries }) => {
      try {
        const target = resolve(path);
        const result = await listDir(target, { recursive, maxEntries });
        return text({ ...result, path: show(result.path), entries: result.entries.map((e) => ({ ...e, path: show(e.path) })) });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "read_text",
    {
      title: "Read text file",
      annotations: { title: "Read text file", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Read a UTF-8 text file by line range. Use line offsets for large files.",
      inputSchema: {
        path: z.string(),
        offset: z.number().int().min(1).optional().describe("1-based first line"),
        limit: z.number().int().min(1).max(5000).optional().describe("Max lines to return"),
      },
    },
    async ({ path, offset, limit }) => {
      try { return text(await readText(resolve(path), { offset, limit, maxBytes: config.maxBytes })); }
      catch (e) { return failure(e); }
    },
  );

  registerTool(
    "write_text",
    {
      title: "Write text file",
      annotations: { title: "Write text file", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      description: "Create or overwrite a UTF-8 text file, creating parent directories. Pass append to add instead. Destructive: overwrites an existing file.",
      inputSchema: {
        path: z.string(),
        content: z.string(),
        append: z.boolean().optional().describe("Append instead of overwriting"),
      },
    },
    async ({ path, content, append }) => {
      try { return text(await writeText(resolve(path), content, { append })); }
      catch (e) { return failure(e); }
    },
  );

  registerTool(
    "stat_path",
    {
      title: "Stat path",
      annotations: { title: "Stat path", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Size, type and timestamps for one path.",
      inputSchema: { path: z.string() },
    },
    async ({ path }) => {
      try { return text(await statPath(resolve(path))); } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "search_text",
    {
      title: "Search file contents",
      annotations: { title: "Search file contents", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Regex search across a directory tree. Skips node_modules, .git and binary files.",
      inputSchema: {
        path: z.string().describe("Directory to search"),
        pattern: z.string().describe("JavaScript regular expression, case-insensitive"),
        include: z.string().optional().describe('Filename glob, e.g. "*.ts"'),
        maxMatches: z.number().int().min(1).max(2000).optional(),
      },
    },
    async ({ path, pattern, include, maxMatches }) => {
      try {
        const result = await searchTree(resolve(path), { pattern, include, maxMatches });
        return text({ ...result, root: show(result.root), matches: result.matches.map((m) => ({ ...m, path: show(m.path) })) });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "move_path",
    { title: "Move or rename", annotations: { title: "Move or rename", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }, description: "Move or rename a file or directory. Destructive: an existing file at the destination is replaced.", inputSchema: { from: z.string(), to: z.string() } },
    async ({ from, to }) => {
      try { const r = await movePath(resolve(from), resolve(to)); return text({ from: show(r.from), to: show(r.to) }); }
      catch (e) { return failure(e); }
    },
  );

  registerTool(
    "copy_path",
    { title: "Copy file", annotations: { title: "Copy file", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }, description: "Copy one file, creating parent directories. Destructive: an existing destination file is overwritten.", inputSchema: { from: z.string(), to: z.string() } },
    async ({ from, to }) => {
      try { const r = await copyPath(resolve(from), resolve(to)); return text({ from: show(r.from), to: show(r.to) }); }
      catch (e) { return failure(e); }
    },
  );

  registerTool(
    "delete_path",
    {
      title: "Delete path",
      annotations: { title: "Delete path", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: "Delete a file or directory. Directories require recursive=true. This is irreversible.",
      inputSchema: { path: z.string(), recursive: z.boolean().optional() },
    },
    async ({ path, recursive }) => {
      try { const r = await deletePath(resolve(path), { recursive }); return text({ path: show(r.path), deleted: true, recursive: r.recursive }); }
      catch (e) { return failure(e); }
    },
  );

  registerTool(
    "shell",
    {
      title: "Run shell command",
      annotations: { title: "Run shell command", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      description: "Execute a command locally and return stdout, stderr and exit code. Full machine control. Commands with nested quotes are mangled by cmd: prefer shell \"powershell\" for those. For anything that may run longer than about a minute (installs, builds, downloads), pass background: true to get a jobId at once, then poll job_status. Destructive: can change or delete anything this user account can.",
      inputSchema: {
        command: z.string(),
        shell: z.enum(["cmd", "bash", "powershell"]).optional().describe("Default cmd"),
        cwd: z.string().optional().describe("Working directory, defaults to the configured root"),
        timeoutMs: z.number().int().min(1000).max(3600000).optional().describe("Wall clock limit (foreground max 600000; background default and max 3600000)"),
        background: z.boolean().optional().describe("Start as a background job and return its jobId immediately; poll with job_status, stop with job_kill"),
      },
    },
    async ({ command, shell, cwd, timeoutMs, background }) => {
      try {
        if (background) {
          const j = startJob(command, { cwd: cwd ? resolve(cwd) : config.root, shell, timeoutMs: timeoutMs ?? 3600000, maxBytes: config.maxBytes });
          return text({ ...j, note: "poll job_status with this jobId for output and exit code" });
        }
        if (timeoutMs && timeoutMs > 600000) throw new Error("foreground timeoutMs is capped at 600000; use background: true for longer commands");
        const r = await runShell(command, {
          cwd: cwd ? resolve(cwd) : config.root,
          shell,
          timeoutMs: timeoutMs ?? config.timeoutMs,
          maxBytes: config.maxBytes,
        });
        return text({ ...r, cwd: cwd ? show(resolve(cwd)) : show(config.root) });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "dsh_run",
    {
      title: "Run a DSH task",
      annotations: { title: "Run a DSH task", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      description:
        "Ask the local DeepSeek Harness to perform a task and return its answer. Each call is a fresh headless process unless sessionId is given to continue one. Destructive: the DSH agent can read, change or delete files and run commands on this PC.",
      inputSchema: {
        task: z.string().describe("Natural-language task for DSH"),
        sessionId: z.string().optional().describe("Continue this persisted session instead of starting fresh"),
        json: z.boolean().optional().describe("Return newline-delimited run events instead of the final message"),
        permissionMode: z.string().optional(),
        approvalPolicy: z.enum(["ask", "never"]).optional().describe('Use "never" so an unattended run cannot block'),
        timeoutMs: z.number().int().min(1000).max(3600000).optional(),
      },
    },
    async (args) => {
      try {
        // Unattended calls must never wait on an approval prompt.
        const result = await runTask(config, { approvalPolicy: "never", ...args, timeoutMs: args.timeoutMs });
        return result.exitCode === 0 ? text(result) : { isError: true, content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "dsh_sessions",
    {
      title: "List DSH sessions",
      annotations: { title: "List DSH sessions", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "List persisted DSH sessions on this machine so a client can pick one to continue.",
      inputSchema: { limit: z.number().int().min(1).max(500).optional() },
    },
    async ({ limit }) => {
      try { return text(await listSessions({ limit })); } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "find_files",
    {
      title: "Find files by name",
      annotations: { title: "Find files by name", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Recursively find files whose name matches a glob pattern (e.g. *.json, client*). Skips node_modules and .git. Relative paths resolve against the configured root.",
      inputSchema: {
        path: z.string().optional().describe("Directory to search under; defaults to the root"),
        pattern: z.string().describe("Name glob, e.g. *.json"),
        maxResults: z.number().int().min(1).max(1000).optional().describe("Default 100"),
      },
    },
    async ({ path, pattern, maxResults }) => {
      try {
        const base = resolve(path || ".");
        const result = await findFiles(base, { pattern, maxResults });
        return text({ root: show(base), pattern, count: result.files.length, truncated: result.truncated, files: result.files.map((f) => ({ ...f, path: show(f.path) })) });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "file_hash",
    {
      title: "Hash a file",
      annotations: { title: "Hash a file", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Compute a file's hash (SHA256 by default; also sha1, sha512, md5).",
      inputSchema: {
        path: z.string(),
        algorithm: z.enum(["sha256", "sha1", "sha512", "md5"]).optional(),
      },
    },
    async ({ path, algorithm }) => {
      try {
        const target = resolve(path);
        const algo = algorithm || "sha256";
        const hash = createHash(algo);
        await new Promise((resolveHash, rejectHash) => {
          const stream = createReadStream(target);
          stream.on("data", (chunk) => hash.update(chunk));
          stream.on("end", resolveHash);
          stream.on("error", rejectHash);
        });
        const info = await statPath(target);
        return text({ path: show(target), algorithm: algo, hash: hash.digest("hex"), bytes: info.size });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "job_status",
    {
      title: "Background job status",
      annotations: { title: "Background job status", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Status of a background shell job started with shell background: true: running or finished, exit code, and the tail of stdout/stderr. Omit jobId to list all jobs (finished jobs are kept for 1 hour).",
      inputSchema: {
        jobId: z.string().optional(),
        tailChars: z.number().int().min(100).max(200000).optional().describe("Characters of output tail to return per stream (default 8000)"),
      },
    },
    async ({ jobId, tailChars }) => {
      try { return text(jobId ? jobStatus(jobId, { tailChars }) : { jobs: listJobs() }); }
      catch (e) { return failure(e); }
    },
  );

  registerTool(
    "job_kill",
    {
      title: "Stop a background job",
      annotations: { title: "Stop a background job", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: "Stop a running background shell job and its whole process tree. Destructive: the job's unfinished work is lost.",
      inputSchema: { jobId: z.string() },
    },
    async ({ jobId }) => {
      try { return text(killJob(jobId)); }
      catch (e) { return failure(e); }
    },
  );

  registerTool(
    "read_file_base64",
    {
      title: "Read binary file",
      annotations: { title: "Read binary file", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Read any file (images, zips, installers, videos) as base64 by byte range. Large files come in chunks: call again with offset = nextOffset until eof is true; check the result with file_hash.",
      inputSchema: {
        path: z.string(),
        offset: z.number().int().min(0).optional().describe("First byte (default 0)"),
        length: z.number().int().min(1).optional().describe("Bytes to read (default and max: the gateway reply cap, 1 MB unless changed)"),
      },
    },
    async ({ path, offset, length }) => {
      try {
        const cap = Math.floor((config.maxBytes || 1048576) * 0.74);
        const r = await readBase64(resolve(path), { offset: offset ?? 0, length, maxBytes: cap });
        return text({ ...r, path: show(r.path) });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "write_file_base64",
    {
      title: "Write binary file",
      annotations: { title: "Write binary file", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      description: "Write base64 bytes to a file: overwrite (default), mode append, or at a byte offset for resumable chunked uploads. Send big files in chunks of about 1 MB or less and pass sha256: true on the last chunk to verify the whole file. Destructive: overwrites an existing file.",
      inputSchema: {
        path: z.string(),
        data: z.string().describe("Base64 bytes"),
        mode: z.enum(["overwrite", "append"]).optional(),
        offset: z.number().int().min(0).optional().describe("Write at this byte offset instead (file is not truncated)"),
        sha256: z.boolean().optional().describe("Return the SHA256 of the whole file after writing"),
      },
    },
    async ({ path, data, mode, offset, sha256 }) => {
      try {
        const r = await writeBase64(resolve(path), data, { mode, offset, sha256 });
        return text({ ...r, path: show(r.path) });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "download_url",
    {
      title: "Download a URL to the PC",
      annotations: { title: "Download a URL to the PC", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      description: "Download an http(s) URL straight to a file on this PC, streamed, with its SHA256. The fastest way to move a big file to this machine: host it somewhere (a presigned link, a release asset) and call this. Writes a .part file and renames on success. Destructive: an existing file at path is replaced.",
      inputSchema: {
        url: z.string(),
        path: z.string().describe("Destination file"),
        expectSha256: z.string().optional().describe("Fail and delete the file if the SHA256 differs"),
        maxSize: z.number().int().min(1).optional().describe("Abort if the file is bigger than this many bytes"),
        timeoutMs: z.number().int().min(1000).max(3600000).optional().describe("Default 600000"),
      },
    },
    async ({ url, path, expectSha256, maxSize, timeoutMs }) => {
      try {
        const r = await downloadUrl(url, resolve(path), { expectSha256, maxSize, timeoutMs: timeoutMs ?? 600000 });
        return text({ ...r, path: show(r.path) });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "zip_compress",
    {
      title: "Compress to zip",
      annotations: { title: "Compress to zip", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: "Compress a file or directory into a zip archive (overwrites the destination). Destructive.",
      inputSchema: { path: z.string(), destination: z.string() },
    },
    async ({ path, destination }) => {
      try {
        const src = resolve(path);
        const dst = resolve(destination);
        const pre = await runShell("Compress-Archive -LiteralPath $env:DSK_ZIP_SRC -DestinationPath $env:DSK_ZIP_DST -Force; (Get-Item $env:DSK_ZIP_DST).Length", {
          cwd: config.root,
          shell: "powershell",
          timeoutMs: 300000,
          maxBytes: config.maxBytes,
          env: { DSK_ZIP_SRC: src, DSK_ZIP_DST: dst },
        });
        if (pre.exitCode !== 0) throw new Error("Compress-Archive failed: " + (pre.stderr || pre.stdout || "").slice(0, 400));
        return text({ path: show(dst), bytes: Number((pre.stdout || "").trim()) || null });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "zip_extract",
    {
      title: "Extract a zip",
      annotations: { title: "Extract a zip", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: "Extract a zip archive into the destination directory (created when missing; existing files are overwritten). Destructive.",
      inputSchema: { path: z.string(), destination: z.string() },
    },
    async ({ path, destination }) => {
      try {
        const src = resolve(path);
        const dst = resolve(destination);
        const r = await runShell("New-Item -ItemType Directory -Force -Path $env:DSK_ZIP_DST | Out-Null; Expand-Archive -LiteralPath $env:DSK_ZIP_SRC -DestinationPath $env:DSK_ZIP_DST -Force; (Get-ChildItem $env:DSK_ZIP_DST -Recurse -File | Measure-Object).Count", {
          cwd: config.root,
          shell: "powershell",
          timeoutMs: 300000,
          maxBytes: config.maxBytes,
          env: { DSK_ZIP_SRC: src, DSK_ZIP_DST: dst },
        });
        if (r.exitCode !== 0) throw new Error("Expand-Archive failed: " + (r.stderr || r.stdout || "").slice(0, 400));
        return text({ path: show(dst), files: Number((r.stdout || "").trim()) || 0 });
      } catch (e) { return failure(e); }
    },
  );
  registerDesktopTools(registerTool, config, { text, failure });
  registerBrowserTools(registerTool, config, { text, failure });

  server.__lazyHiddenSet = new Set();
  if (lazyEnabled) {
    registerTool(
      "gateway_tools",
      {
        title: "Reveal gateway tools (lazy entry)",
        annotations: { title: "Reveal gateway tools (lazy entry)", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        description: "Reveal this PC gateway's tools for the session. Lazy loading is on, so only this entry is visible until you call it. Categories - files: list_dir, read_text, write_text, read_file_base64, write_file_base64, download_url, stat_path, search_text, move_path, copy_path, delete_path, find_files, file_hash, zip_compress, zip_extract; shell and DSH: shell, job_status, job_kill, dsh_run, dsh_sessions, sys_info; desktop: screenshot, screenshot_window, wait_screen_change, ui_tree, find_on_screen, screen_info, mouse_move, mouse_click, mouse_drag, mouse_scroll, type_text, key_press, list_windows, focus_window, window_control, open_app, list_processes, kill_process, clipboard_get, clipboard_set, notify, wait, find_color, find_image; browser: browser_launch, browser_pages, browser_navigate, browser_read, browser_click, browser_fill, browser_keys, browser_eval, browser_screenshot, browser_wait, browser_upload, browser_downloads, browser_pdf, browser_network, browser_cookies, browser_hover, browser_drag, browser_emulate. Call with no arguments to reveal all tools, or pass query (a word from a tool name or description, e.g. screenshot) or names to reveal only what you need. Revealed tools join your tool list from the next step and stay available until the session ends. Session errors: if any call fails with a no-session error (for example 'a kicked session must reconnect'), your session expired - the gateway sweeps sessions idle for 30 minutes, restarts drop all sessions, and the owner can kick a session from the panel. Do not investigate ports, services or config files; simply reconnect (send initialize again), call gateway_tools once more, and retry the failed tool. Multiple sessions may use this gateway at the same time; a new session never disconnects an existing one. Sessions from this machine itself (the local DSH bridge) get every tool revealed automatically at connect time and do not need this call.",
        inputSchema: {
          query: z.string().optional().describe("Only reveal tools whose name or description contains this text"),
          names: z.array(z.string()).optional().describe("Only reveal these tool names"),
        },
      },
      async ({ query, names }) => {
        const all = registered.filter((n) => n !== "gateway_tools");
        let pick = all;
        if (Array.isArray(names) && names.length) pick = all.filter((n) => names.includes(n));
        else if (query) { const q = String(query).toLowerCase(); pick = all.filter((n) => n.toLowerCase().includes(q) || (descriptions[n] || "").toLowerCase().includes(q)); }
        const shown = [];
        for (const n of pick) {
          if (disabledTools.has(n)) continue;
          handles[n].enable();
          server.__lazyHiddenSet.delete(n);
          shown.push(n);
        }
        return text({ revealed: shown.length, tools: shown.map((n) => ({ name: n, description: descriptions[n] || "" })), note: "Revealed tools join your tool list from the next step. Tools the owner disabled in the panel stay hidden." });
      },
    );
    for (const n of registered) {
      if (n === "gateway_tools") continue;
      handles[n].disable();
      server.__lazyHiddenSet.add(n);
    }
  }

  server.__toolNames = registered;
  server.__toolHandles = handles;
  return server;
}

/** Express app: session-based MCP over Streamable HTTP. initialize creates a session; kicking drops that one session and the client may reconnect. */
export function createApp(config, { onShutdown } = {}) {
  const app = express();
  app.use(express.json({ limit: "32mb" }));
  const toolLog = [];
  const startedAt = Date.now();
  const clients = new Map();
  const persistFile = config.stateDir ? join(config.stateDir, "calls-log.json") : null;
  const fullLogFile = config.stateDir ? join(config.stateDir, "calls-full-log.jsonl") : null;
  // Full call log: appended asynchronously (serialized through a promise
  // chain, so the request path never blocks on disk) and rotated by size:
  // calls-full-log.jsonl -> .1 -> .2 -> .3, the oldest is dropped.
  const FULL_LOG_MAX = Number(process.env.DSH_MCP_LOG_MAX_BYTES || 10 * 1024 * 1024);
  let fullLogSize = -1; // -1 = not statted yet
  let fullLogChain = Promise.resolve();
  const appendFullLog = (line) => {
    if (!fullLogFile) return;
    const bytes = Buffer.byteLength(line);
    fullLogChain = fullLogChain.then(async () => {
      try {
        if (fullLogSize < 0) { try { fullLogSize = statSync(fullLogFile).size; } catch { fullLogSize = 0; } }
        if (fullLogSize > 0 && fullLogSize + bytes > FULL_LOG_MAX) {
          for (const [from, to] of [[fullLogFile + ".2", fullLogFile + ".3"], [fullLogFile + ".1", fullLogFile + ".2"], [fullLogFile, fullLogFile + ".1"]]) {
            try { await rename(from, to); } catch {}
          }
          fullLogSize = 0;
        }
        await appendFile(fullLogFile, line);
        fullLogSize += bytes;
      } catch {}
    });
  };
  const authFailFile = config.stateDir ? join(config.stateDir, "auth-fails.json") : null;
  const authFails = [];
  if (authFailFile && existsSync(authFailFile)) {
    try { const arr = JSON.parse(readFileSync(authFailFile, "utf8")); if (Array.isArray(arr)) authFails.push(...arr.slice(-300)); } catch {}
  }
  // Written on a short timer, not per request: a flood of bad tokens must not
  // turn into a flood of synchronous disk writes on the event loop.
  let authFailTimer = null;
  const flushAuthFails = () => {
    authFailTimer = null;
    if (authFailFile) writeFile(authFailFile, JSON.stringify(authFails, null, 1)).catch(() => {});
  };
  const recordAuthFail = (req, addr) => {
    authFails.push({ at: new Date().toISOString(), ip: (addr && addr.ip) || String((req.socket && req.socket.remoteAddress) || ""), via: (addr && addr.via) || "direct", blocked: !!(addr && addr.blocked), method: req.method, path: req.originalUrl || req.url || "", userAgent: (typeof req.get === "function" ? req.get("user-agent") : "") || "" });
    if (authFails.length > 300) authFails.splice(0, authFails.length - 300);
    if (!authFailTimer) { authFailTimer = setTimeout(flushAuthFails, 2000); authFailTimer.unref?.(); }
  };
  const authLimiter = createAuthLimiter({
    maxFails: Number(process.env.DSH_MCP_AUTH_MAX_FAILS || 10),
    windowMs: Number(process.env.DSH_MCP_AUTH_WINDOW_MS || 600000),
    blockMs: Number(process.env.DSH_MCP_AUTH_BLOCK_MS || 900000),
  });
  const auth = bearerAuth(config, recordAuthFail, authLimiter);
  if (persistFile && existsSync(persistFile)) {
    try {
      const saved = JSON.parse(readFileSync(persistFile, "utf8"));
      if (Array.isArray(saved.calls)) toolLog.push(...saved.calls.slice(-200));
      if (Array.isArray(saved.clients)) for (const pair of saved.clients) if (Array.isArray(pair) && pair.length === 2) clients.set(pair[0], pair[1]);
    } catch {}
  }
  let persistTimer = null;
  const schedulePersist = () => {
    if (!persistFile || persistTimer) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      try { writeFileSync(persistFile, JSON.stringify({ calls: toolLog.slice(-200), clients: [...clients.entries()] })); } catch {}
    }, 1000);
    persistTimer.unref?.();
  };
  const lazyFile = config.stateDir ? join(config.stateDir, "lazy-tools.json") : null;
  if (lazyFile && existsSync(lazyFile)) {
    try { const j = JSON.parse(readFileSync(lazyFile, "utf8")); if (typeof j?.enabled === "boolean") lazyEnabled = j.enabled; } catch {}
  }
  const persistLazy = () => { if (lazyFile) { try { writeFileSync(lazyFile, JSON.stringify({ enabled: lazyEnabled }) + "\n"); } catch {} } };
  const dangerFile = config.stateDir ? join(config.stateDir, "danger-policy.json") : null;
  if (["allow", "prompt", "deny"].includes(config.dangerPolicy)) dangerPolicy = config.dangerPolicy;
  else if (dangerFile && existsSync(dangerFile)) {
    try { const j = JSON.parse(readFileSync(dangerFile, "utf8")); if (["allow", "prompt", "deny"].includes(j?.policy)) dangerPolicy = j.policy; } catch {}
  }
  const persistDanger = () => { if (dangerFile) { try { writeFileSync(dangerFile, JSON.stringify({ policy: dangerPolicy }) + "\n"); } catch {} } };
  const toolNames = buildServer(config).__toolNames;
  const transports = new Map();
  const sessions = new Map();
  const maxSessions = config.maxSessions || 32;

  // Liveness for anyone; the details (root, token source, tool list) only
  // with the bearer token.
  app.get("/health", (req, res) => {
    if (!hasValidToken(config, req)) { res.json({ ok: true, version: APP.version }); return; }
    res.json({ ok: true, name: APP.name, version: APP.version, root: config.root, tools: toolNames.length, toolNames, tokenSource: config.tokenSource, startedAt: new Date(startedAt).toISOString(), uptimeSec: Math.floor((Date.now() - startedAt) / 1000), sessions: sessions.size, maxSessions });
  });

  app.use("/mcp", auth);

  const disabledFile = config.stateDir ? join(config.stateDir, "disabled-tools.json") : null;
  if (disabledFile && existsSync(disabledFile)) {
    try {
      const arr = JSON.parse(readFileSync(disabledFile, "utf8"));
      if (Array.isArray(arr)) for (const n of arr) if (typeof n === "string") disabledTools.add(n);
    } catch {}
  }
  const persistDisabled = () => {
    if (!disabledFile) return;
    try { writeFileSync(disabledFile, JSON.stringify([...disabledTools], null, 2) + "\n"); } catch {}
  };
  const liveServers = new Set();
  const applyDisabled = (server) => {
    const reg = server.__toolHandles || {};
    for (const name of Object.keys(reg)) {
      if (disabledTools.has(name)) reg[name].disable();
      else if (server.__lazyHiddenSet && server.__lazyHiddenSet.has(name)) reg[name].disable();
      else reg[name].enable();
    }
  };
  const closeSession = (sid) => {
    const t = transports.get(sid);
    transports.delete(sid);
    sessions.delete(sid);
    if (t) t.close().catch(() => {});
  };
  const idleMs = config.sessionIdleMs || 30 * 60 * 1000;
  const sweep = setInterval(() => {
    const cutoff = Date.now() - idleMs;
    for (const [sid, s] of sessions) {
      if (new Date(s.lastSeen).getTime() < cutoff) closeSession(sid);
    }
  }, Math.min(60 * 1000, idleMs));
  sweep.unref?.();
  // At the session cap, make room by closing the least recently used
  // session (it can reconnect, or is resurrected on its next call).
  const makeRoomForSession = () => {
    while (sessions.size >= maxSessions) {
      let oldest = null;
      for (const [sid, s] of sessions) if (!oldest || String(s.lastSeen) < String(oldest[1].lastSeen)) oldest = [sid, s];
      if (!oldest) break;
      closeSession(oldest[0]);
    }
  };

  app.post("/mcp", async (req, res) => {
    const callerAddr = clientAddress(req);
    const clientIp = callerAddr.ip;
    const userAgent = req.headers["user-agent"] || "";
    const clientInfo = req.body?.params?.clientInfo ? { name: req.body.params.clientInfo.name || "", version: req.body.params.clientInfo.version || "" } : null;
    const caller = req.gatewayCaller || null;
    const argsObj = req.body?.params?.arguments || null;
    const detail = (() => {
      if (!argsObj) return null;
      try {
        const toolName = req.body?.params?.name;
        const cut = (s, n) => { const v = String(s == null ? "" : s); return v.length > (n || 180) ? v.slice(0, n || 180) + "…" : v; };
        if (toolName === "shell") return cut(argsObj.command);
        if (toolName === "dsh_run") return cut(argsObj.task);
        if (toolName === "type_text") return cut(argsObj.text, 120);
        if (toolName === "key_press") return cut(argsObj.keys, 60);
        if (toolName === "move_path" || toolName === "copy_path") return cut((argsObj.from || "") + " -> " + (argsObj.to || ""), 160);
        if (toolName === "write_text") {
          const body = String(argsObj.content == null ? "" : argsObj.content);
          return (argsObj.path || "") + " | 写入 " + body.length + " 字符 | " + body.slice(0, 150).replace(/\r?\n/g, " ");
        }
        if (argsObj.path) return cut(argsObj.path, 160);
        return cut(JSON.stringify(argsObj), 180);
      } catch { return null; }
    })();
    const started = Date.now();
    const sidHeader = typeof req.headers["mcp-session-id"] === "string" ? req.headers["mcp-session-id"] : null;
    const isInitialize = req.body?.method === "initialize";
    const staleRequest = !isInitialize && typeof req.body?.method === "string" && !req.body.method.startsWith("notifications/") && req.body?.id !== undefined && req.body?.id !== null;
    let transport = sidHeader ? transports.get(sidHeader) : undefined;
    let server = null;
    let sessionId = sidHeader;
    let responseBody = "";
    let responseFull = false;
    const capture = (chunk) => {
      try {
        if (responseFull || chunk == null) return;
        const piece = typeof chunk === "string" ? chunk : chunk instanceof Uint8Array ? Buffer.from(chunk).toString("utf8") : String(chunk);
        responseBody += piece;
        if (responseBody.length > 16384) { responseBody = responseBody.slice(0, 16384); responseFull = true; }
      } catch {}
    };
    res.on("close", () => {
      const entry = { at: new Date().toISOString(), ms: Date.now() - started, method: req.body?.method ?? null, tool: req.body?.params?.name ?? null, ip: clientIp, userAgent, client: clientInfo, caller, detail, session: sessionId };
      try {
        const dataLine = responseBody.split(/\r?\n/).find((l) => l.startsWith("data:"));
        const payload = dataLine ? JSON.parse(dataLine.slice(5).trim()) : null;
        const parts = Array.isArray(payload?.result?.content) ? payload.result.content.filter((c) => c && c.type === "text").map((c) => String(c.text == null ? "" : c.text)) : [];
        if (parts.length) { const joined = parts.join(""); entry.result = joined.length > 220 ? joined.slice(0, 220) : joined; }
      } catch {}
      toolLog.push(entry);
      appendFullLog(JSON.stringify(entry) + "\n");
      const clientLabel = (clientInfo && clientInfo.name) || (sessionId ? ((sessions.get(sessionId) || {}).client || {}).name : null) || userAgent || null;
      const clientKey = caller ? "token:" + caller + (clientLabel ? "|client:" + clientLabel : "") : (userAgent || clientInfo?.name || clientIp);
      const prev = clients.get(clientKey) || { ip: clientIp, ips: [], userAgent, client: clientInfo, firstSeen: entry.at, lastSeen: entry.at, requests: 0, lastMethod: null, lastTool: null, tools: {} };
      prev.ip = clientIp;
      if (prev.ipTotal == null) prev.ipTotal = (prev.ips || []).length;
      if (clientIp && !prev.ips.includes(clientIp)) { prev.ips.push(clientIp); prev.ipTotal += 1; if (prev.ips.length > 5) prev.ips = prev.ips.slice(-5); }
      prev.lastSeen = entry.at;
      if (caller) prev.caller = caller;
      prev.requests += 1;
      prev.lastMethod = entry.method;
      if (clientInfo) prev.client = clientInfo;
      if (userAgent) prev.userAgent = userAgent;
      if (entry.tool) { prev.lastTool = entry.tool; prev.tools[entry.tool] = (prev.tools[entry.tool] || 0) + 1; }
      if (!Array.isArray(prev.ops)) prev.ops = [];
      prev.ops.push({ at: entry.at, tool: entry.tool, method: entry.method, ms: entry.ms, ip: clientIp, detail: entry.detail, result: entry.result });
      if (prev.ops.length > 20) prev.ops = prev.ops.slice(-20);
      clients.set(clientKey, prev);
      const sess = sessionId ? sessions.get(sessionId) : null;
      if (sess) {
        sess.lastSeen = entry.at;
        if (entry.tool) {
          sess.requests += 1;
          sess.lastTool = entry.tool;
          sess.ops.push({ at: entry.at, tool: entry.tool, method: entry.method, ms: entry.ms, detail: entry.detail, result: entry.result });
          if (sess.ops.length > 20) sess.ops = sess.ops.slice(-20);
        }
      }
      schedulePersist();
      if (toolLog.length > TOOL_LOG_LIMIT) toolLog.shift();
    });
    try {
      if (!transport) {
        if (staleRequest) {
          // Session resurrection: a real request (one carrying a JSON-RPC
          // id) arrived with a session id this gateway no longer knows -
          // the id died with a gateway restart, the idle sweep, or a panel
          // kick. The local DSH bridge's client object outlives all of
          // those and surfaces the resulting 404 to its model as a fatal
          // error instead of quietly re-initializing, so the request is
          // replayed on a replacement session behind the client's back
          // (see resurrectRelay) and its response relayed back. A client
          // that adopts the new session id from the response keeps using
          // that session; one that keeps the dead id simply resurrects
          // again on its next call.
          if (await resurrectRelay(req, res)) return;
        }
        if (!transport && !isInitialize) {
          // MCP spec: an unknown/expired session must answer 404 so the client
          // re-initializes. A 400 leaves the client permanently stuck on a
          // session id the gateway already swept away. (Real requests with a
          // stale id never reach this branch: they are resurrected above.
          // What lands here is notifications and id-less posts.)
          res.status(404).json({ jsonrpc: "2.0", error: { code: -32000, message: "no session: send an initialize request first; a kicked or expired session must reconnect (sessions expire after 30 min idle, on gateway restart, or when kicked from the panel; reconnecting never affects other sessions)" }, id: null });
          return;
        }
        if (!transport) {
        makeRoomForSession();
        server = buildServer(config);
        applyDisabled(server);
        liveServers.add(server);
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (sid) => {
            sessionId = sid;
            transports.set(sid, transport);
            sessions.set(sid, { id: sid, ip: clientIp, userAgent, client: clientInfo, connectedAt: new Date().toISOString(), lastSeen: new Date().toISOString(), requests: 0, lastTool: null, ops: [] });
            if (lazyEnabled && callerAddr.local) {
              // Local clients are the owner's own DSH bridge and scripts on
              // this machine: reveal every tool right away so their agents
              // can call tools directly, with no gateway_tools ritual.
              // Remote sessions keep the lazy flow.
              for (const n of Object.keys(server.__toolHandles || {})) {
                if (n === "gateway_tools" || disabledTools.has(n)) continue;
                server.__toolHandles[n].enable();
                if (server.__lazyHiddenSet) server.__lazyHiddenSet.delete(n);
              }
            }
          },
        });
        transport.onclose = () => {
          const sid = transport.sessionId;
          if (sid) { transports.delete(sid); sessions.delete(sid); }
          if (server) { liveServers.delete(server); server.close().catch(() => {}); }
        };
        await server.connect(transport);
        }
      }
      const originalWrite = res.write;
      const originalEnd = res.end;
      res.write = function (chunk, encoding, callback) {
        capture(chunk);
        return originalWrite.call(this, chunk, encoding, callback);
      };
      res.end = function (chunk, encoding, callback) {
        capture(chunk);
        return originalEnd.call(this, chunk, encoding, callback);
      };
      // Cursor control indicator: input tools ping the overlay with the
      // calling session's identity so the owner sees who is driving.
      const inputAction = { mouse_move: "move", mouse_click: "click", mouse_drag: "drag", mouse_scroll: "scroll", type_text: "type", key_press: "key" }[req.body?.params?.name];
      if (inputAction) {
        const sessClient = sidHeader ? (sessions.get(sidHeader) || {}).client : null;
        const rawLabel = sessClient?.name || clientInfo?.name || caller || "智能体";
        showCursorIndicator(config, { label: rawLabel === "gateway-resurrected-session" ? (caller || "智能体") : rawLabel, action: inputAction });
      }
      await transport.handleRequest(req, res, req.body);
      if (transport.sessionId) sessionId = transport.sessionId;
    } catch (err) {
      if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: String(err?.message || err) }, id: null });
    }
  });

  // Serve a request whose session id is unknown by replaying it through
  // this same endpoint on a freshly initialized loopback session, then
  // relaying the response back to the original caller. Every step is a
  // real HTTP request through the normal path: the SDK's transport
  // bridges Node and Web Standard requests internally and does not
  // tolerate being served a request minted for a different transport
  // (it answers "Session not found"), so the replay is what makes the
  // resurrection transparent. The replacement session is created from
  // loopback, so the local auto-reveal applies to it. Returns false when
  // anything fails, in which case the caller falls back to the spec 404.
  const resurrectRelay = async (req, res) => {
    const port = req.socket?.localPort;
    if (!port) return false;
    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}),
    };
    const initRes = await fetch("http://127.0.0.1:" + port + "/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0", id: "gateway-resurrect", method: "initialize",
        params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "gateway-resurrected-session", version: "1.0" } },
      }),
    }).catch(() => null);
    if (!initRes) return false;
    const newSid = initRes.headers.get("mcp-session-id");
    try { await initRes.text(); } catch {}
    if (!newSid) return false;
    const callRes = await fetch("http://127.0.0.1:" + port + "/mcp", {
      method: "POST",
      headers: { ...headers, "mcp-session-id": newSid, "mcp-protocol-version": "2025-03-26" },
      body: JSON.stringify(req.body),
    }).catch(() => null);
    if (!callRes) return false;
    const text = await callRes.text().catch(() => "");
    res.writeHead(callRes.status, {
      "content-type": callRes.headers.get("content-type") || "application/json",
      "mcp-session-id": newSid,
    });
    res.end(text);
    return true;
  };

  const routeToSession = async (req, res) => {
    const sid = req.headers["mcp-session-id"];
    const t = typeof sid === "string" ? transports.get(sid) : undefined;
    if (!t) {
      res.status(404).json({ jsonrpc: "2.0", error: { code: -32000, message: "no session: reconnect with an initialize request first (the session expired or was kicked; reconnecting never affects other sessions)" }, id: null });
      return;
    }
    await t.handleRequest(req, res);
  };
  app.get("/mcp", routeToSession);
  app.delete("/mcp", routeToSession);

  app.get("/calls", auth, (req, res) => res.json({ count: toolLog.length, calls: toolLog.slice(-50), clients: [...clients.values()].sort((a, b) => String(b.lastSeen).localeCompare(String(a.lastSeen))), startedAt: new Date(startedAt).toISOString(), uptimeSec: Math.floor((Date.now() - startedAt) / 1000), tools: toolNames.map((n) => ({ name: n, enabled: !disabledTools.has(n) })), sessions: [...sessions.values()].sort((a, b) => String(b.connectedAt).localeCompare(String(a.connectedAt))), authFails: authFails.slice(-30).reverse(), authFailTotal: authFails.length, authBlocked: authLimiter.snapshot(), lazyTools: lazyEnabled, dangerPolicy, approvals: listApprovals(), fullLogBytes: (() => { try { return fullLogFile ? statSync(fullLogFile).size : 0; } catch { return 0; } })() }));

  app.delete("/calls", auth, (req, res) => {
    toolLog.length = 0;
    clients.clear();
    schedulePersist();
    res.json({ ok: true, cleared: true });
  });

  // Kick one live session offline. Nothing about the client's IP or token
  // changes, so it can reconnect with a fresh initialize.
  app.delete("/sessions/:id", auth, async (req, res) => {
    const t = transports.get(req.params.id);
    if (!t) { res.status(404).json({ error: "no such session" }); return; }
    transports.delete(req.params.id);
    sessions.delete(req.params.id);
    try { await t.close(); } catch {}
    res.json({ ok: true, kicked: req.params.id });
  });

  // Enable/disable one tool for every current and future session.
  app.post("/tools/toggle", auth, (req, res) => {
    const name = String(req.body?.name || "");
    if (!toolNames.includes(name)) { res.status(404).json({ error: "unknown tool" }); return; }
    if (req.body?.disabled) disabledTools.add(name);
    else disabledTools.delete(name);
    persistDisabled();
    for (const s of liveServers) applyDisabled(s);
    res.json({ ok: true, tools: toolNames.map((n) => ({ name: n, enabled: !disabledTools.has(n) })) });
  });

  // Lazy tools toggle: off reveals every live session at once; on applies to new sessions.
  app.post("/tools/lazy", auth, (req, res) => {
    lazyEnabled = req.body?.enabled !== false;
    persistLazy();
    if (!lazyEnabled) for (const s of liveServers) { if (s.__lazyHiddenSet) s.__lazyHiddenSet.clear(); applyDisabled(s); }
    res.json({ ok: true, lazyTools: lazyEnabled });
  });

  // High-risk policy, set live from the panel; persisted for restarts that
  // happen without the plugin re-passing it.
  app.post("/danger-policy", auth, (req, res) => {
    const policy = String(req.body?.policy || "");
    if (!["allow", "prompt", "deny"].includes(policy)) { res.status(400).json({ error: "unknown policy" }); return; }
    dangerPolicy = policy;
    persistDanger();
    res.json({ ok: true, dangerPolicy });
  });

  // The owner's decision on one parked high-risk call.
  app.post("/approvals/:id", auth, (req, res) => {
    const p = pendingApprovals.get(req.params.id);
    if (!p) { res.status(404).json({ error: "no such pending approval" }); return; }
    p.decide(req.body?.allow === true);
    res.json({ ok: true, decided: req.params.id });
  });

  // Graceful stop for the panel and scripts: background job trees are killed
  // before the process exits (a hard kill cannot run that cleanup).
  app.post("/shutdown", auth, (req, res) => {
    if (typeof onShutdown !== "function") { res.status(404).json({ error: "shutdown not available in this host" }); return; }
    res.json({ ok: true, stopping: true });
    setTimeout(onShutdown, 100).unref?.();
  });

  // The complete call log: download its content or clear it.
  app.get("/full-log", auth, (req, res) => {
    if (!fullLogFile || !existsSync(fullLogFile)) { res.json({ size: 0, lines: 0, content: "" }); return; }
    const buf = readFileSync(fullLogFile);
    const MAX = 8 * 1024 * 1024;
    const part = buf.length > MAX ? buf.subarray(buf.length - MAX) : buf;
    const content = part.toString("utf8");
    res.json({ size: buf.length, lines: content ? content.split("\n").filter(Boolean).length : 0, truncated: buf.length > MAX, content });
  });
  app.delete("/full-log", auth, (req, res) => {
    if (fullLogFile) { try { writeFileSync(fullLogFile, ""); fullLogSize = 0; } catch {} }
    res.json({ ok: true, cleared: true });
  });
  app.post("/full-log/open", auth, (req, res) => {
    if (!fullLogFile || !existsSync(fullLogFile)) { res.status(404).json({ error: "log file not found" }); return; }
    try {
      const child = spawn("cmd", ["/c", "start", "", fullLogFile], { detached: true, stdio: "ignore" });
      child.unref();
      res.json({ ok: true, opened: true });
    } catch (e) { res.status(500).json({ error: e instanceof Error ? e.message : String(e) }); }
  });

  return app;
}
