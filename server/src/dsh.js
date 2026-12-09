import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { runProcess } from "./exec.js";

/** Where DSH keeps its persisted sessions for the headless profile. */
export const SESSIONS_DIR = process.env.DSH_MCP_SESSIONS_DIR || join(homedir(), ".dsh", "sessions");

const DEFAULT_EXE = "D:\\DeepSeek Harness\\DeepSeek Harness.exe";
const DEFAULT_CLI = "D:\\DeepSeek Harness\\resources\\app.asar\\dsh\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\cli.js";

/**
 * The shipped dsh.cmd is a wrapper around the Electron binary with
 * ELECTRON_RUN_AS_NODE=1. Launch that binary directly so arguments stay an
 * array and paths with spaces survive untouched.
 */
function launcher(config) {
  const exe = process.env.DSH_MCP_DSH_EXE || DEFAULT_EXE;
  const cli = process.env.DSH_MCP_DSH_CLI || DEFAULT_CLI;
  return { exe, cli, file: exe, prefix: ["--expose-internals", cli, "--profile", config.dshProfile] };
}

function dshArgs(config, args) {
  const l = launcher(config);
  return { file: l.file, args: [...l.prefix, ...args] };
}

/**
 * Answer one task with a fresh headless run, or continue an existing session.
 * --json emits newline-delimited run events so the client can stream progress.
 */
export async function runTask(config, { task, sessionId, json = false, permissionMode, approvalPolicy, timeoutMs }) {
  const args = [];
  if (json) args.push("--json");
  if (sessionId) args.push("--session-id", sessionId);
  if (permissionMode) args.push("--permission-mode", permissionMode);
  if (approvalPolicy) args.push("--approval-policy", approvalPolicy);
  args.push(task);
  const { file, args: full } = dshArgs(config, args);
  const started = Date.now();
  const result = await runProcess(file, full, {
    cwd: config.root,
    timeoutMs: timeoutMs ?? config.timeoutMs,
    maxBytes: config.maxBytes,
    env: { ELECTRON_RUN_AS_NODE: "1" },
  });
  return { ...result, task, sessionId: sessionId ?? null, durationMs: Date.now() - started };
}

/** Probe the launcher without burning a whole task: --help exits immediately.
 * The answer only changes when DSH is reinstalled, so it is cached for a few
 * minutes instead of spawning the launcher on every sys_info call. */
let probeCache = { at: 0, key: "", value: null };
const PROBE_TTL_MS = 5 * 60 * 1000;
export async function probeDsh(config) {
  const l = launcher(config);
  const cacheKey = l.exe + "|" + l.cli + "|" + config.dshProfile;
  if (probeCache.value && probeCache.key === cacheKey && Date.now() - probeCache.at < PROBE_TTL_MS) return probeCache.value;
  const { file, args } = dshArgs(config, ["--help"]);
  const result = await runProcess(file, args, {
    cwd: config.root,
    timeoutMs: 60000,
    maxBytes: 65536,
    env: { ELECTRON_RUN_AS_NODE: "1" },
  });
  // The CLI lives inside app.asar, which plain fs cannot see, so judge by a real run.
  const value = {
    available: result.exitCode === 0 && /Usage:/.test(result.stdout),
    exe: l.exe,
    cli: l.cli,
    profile: config.dshProfile,
    usable: result.exitCode === 0 && /Usage:/.test(result.stdout),
  };
  probeCache = { at: Date.now(), key: cacheKey, value };
  return value;
}

export async function listSessions({ limit = 50 } = {}) {
  if (!existsSync(SESSIONS_DIR)) return { dir: SESSIONS_DIR, exists: false, count: 0, sessions: [] };
  const rows = [];
  for (const name of readdirSync(SESSIONS_DIR)) {
    const full = join(SESSIONS_DIR, name);
    let info;
    try { info = statSync(full); } catch { continue; }
    rows.push({ id: name, path: full, type: info.isDirectory() ? "dir" : "file", bytes: info.size, modified: info.mtime.toISOString() });
  }
  rows.sort((a, b) => (a.modified < b.modified ? 1 : -1));
  return { dir: SESSIONS_DIR, exists: true, count: rows.length, sessions: rows.slice(0, limit) };
}
