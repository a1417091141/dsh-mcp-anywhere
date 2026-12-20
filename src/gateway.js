import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createConnection } from "node:net";
import { fileURLToPath } from "node:url";
import { findSystemNode } from "./node-runtime.js";

/**
 * All gateway facts live in one directory so this plugin, the gateway process
 * and a human all agree on where the token and pid file live. Paths are
 * resolved lazily: a caller may set the env var after importing this module.
 */
export const stateDir = () => process.env.DSH_MCP_STATE_DIR || join(homedir(), ".dsh", "dsh-mcp-anywhere");
export const tokenFile = () => join(stateDir(), "token.txt");
export const pidFile = () => join(stateDir(), "gateway.pid");
export const DEFAULT_PORT = Number(process.env.DSH_MCP_PORT || 8787);
export const DEFAULT_DIR = process.env.DSH_MCP_DIR || fileURLToPath(new URL("../", import.meta.url));

/** Pre-1.5.0 installs recorded the gateway dir as <plugin>/server; the gateway
 *  now lives at the plugin root. Map a stale configured dir to the new layout
 *  when the new entry file is actually there. */
export function resolveGatewayDir(dir) {
  try {
    if (dir && !existsSync(join(dir, "server.js")) && /[\\/]server$/.test(String(dir))) {
      const parent = join(String(dir), "..");
      if (existsSync(join(parent, "server.js"))) return parent;
    }
  } catch {}
  return dir;
}

function ensureDir() {
  const dir = stateDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function readToken() {
  const file = tokenFile();
  if (!existsSync(file)) return null;
  const t = readFileSync(file, "utf8").trim();
  // Any non-empty token is valid; only a blank file means "no token".
  return t.length > 0 ? t : null;
}

/** Generate a fresh token on first use; a caller-supplied one must be long enough. */
export function writeToken(token) {
  ensureDir();
  const trimmed = typeof token === "string" ? token.trim() : "";
  // A caller-supplied token is used verbatim; only an empty one generates a random value.
  const value = trimmed.length > 0 ? trimmed : randomBytes(32).toString("base64url");
  writeFileSync(tokenFile(), value + "\n", { mode: 0o600 });
  syncBridgeOverride(value);
  return value;
}


const BRIDGE_START = "# >>> dsh-mcp-anywhere:";
const BRIDGE_END = "# <<< dsh-mcp-anywhere <<<";
function bridgeBlock(token) {
  const esc = String(token).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return [
    "# >>> dsh-mcp-anywhere: bridge to the local gateway (machine written) >>>",
    "- id: dsh-mcp-anywhere-bridge",
    "  disabled: false",
    "  config:",
    "    serverName: gateway",
    "    transport: streamable-http",
    "    url: http://127.0.0.1:" + DEFAULT_PORT + "/mcp",
    '    headers: { Authorization: "Bearer ' + esc + '" }',
    "    toolCallTimeoutMs: 120000",
    "    failOnStartupError: false",
    "    reconnect: { enabled: true, initialDelayMs: 500, maxDelayMs: 30000, maxAttempts: 10 }",
    "# <<< dsh-mcp-anywhere <<<",
  ].join("\n");
}

/** Keep the profile patch layer's dsh-mcp-anywhere-bridge override row carrying the
 *  current token, so DSH sessions keep connecting after a token rotation.
 *  Targets any profile whose cordis.patch.yml already holds the marked block;
 *  falls back to the desktop profile. Best effort: never throws. */
export function syncBridgeOverride(token) {
  try {
    const value = token || readToken();
    if (!value) return false;
    const profilesDir = join(homedir(), ".dsh", "profiles");
    if (!existsSync(profilesDir)) return false;
    const block = bridgeBlock(value);
    let updated = 0;
    for (const name of readdirSync(profilesDir)) {
      const f = join(profilesDir, name, "cordis.patch.yml");
      if (!existsSync(f)) continue;
      const yml = readFileSync(f, "utf8");
      const si = yml.indexOf(BRIDGE_START);
      const ei = yml.indexOf(BRIDGE_END);
      if (si >= 0 && ei > si) {
        const next = yml.slice(0, si) + block + yml.slice(ei + BRIDGE_END.length);
        if (next !== yml) writeFileSync(f, next);
        updated++;
      }
    }
    if (updated === 0) {
      const f = join(profilesDir, "desktop", "cordis.patch.yml");
      if (existsSync(f)) {
        let yml = readFileSync(f, "utf8");
        if (!yml.endsWith("\n")) yml += "\n";
        writeFileSync(f, yml + "\n" + block + "\n");
        updated = 1;
      }
    }
    return updated > 0;
  } catch { return false; }
}

export function clearPersistedLog() {
  try {
    const file = join(stateDir(), "calls-log.json");
    if (existsSync(file)) writeFileSync(file, JSON.stringify({ calls: [], clients: [] }) + "\n", { mode: 0o600 });
  } catch {}
}

export function readPid() {
  const file = pidFile();
  if (!existsSync(file)) return null;
  const n = Number(readFileSync(file, "utf8").trim());
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function writePid(pid) {
  ensureDir();
  writeFileSync(pidFile(), String(pid) + "\n", { mode: 0o600 });
}

export function clearPid() {
  try {
    if (existsSync(pidFile())) writeFileSync(pidFile(), "");
  } catch {}
}

/** Best-effort owner of a listening TCP port on Windows, read from netstat. */
function findPortOwner(port) {
  try {
    const out = execFileSync("netstat", ["-ano"], { encoding: "utf8", windowsHide: true });
    for (const line of out.split(/\r?\n/)) {
      if (!line.includes("LISTENING")) continue;
      const cols = line.trim().split(/\s+/);
      const local = cols[1] || "";
      if (!local.endsWith(":" + port)) continue;
      const owner = Number(cols[4]);
      if (Number.isInteger(owner) && owner > 0) return owner;
    }
  } catch {}
  return null;
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A real TCP connect proves the gateway answers, not merely that a pid exists. */
export function probePort(port = DEFAULT_PORT, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const done = (ok) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

export async function getStatus(port = DEFAULT_PORT) {
  const filePid = readPid();
  const listening = await probePort(port);
  const token = readToken();
  // The recorded pid can be stale; the listening port is the authoritative fact.
  const owner = listening ? findPortOwner(port) : null;
  return {
    running: listening,
    listening,
    pid: owner ?? (isAlive(filePid) ? filePid : null),
    pidFilePid: filePid,
    port,
    tokenSet: Boolean(token),
    tokenPreview: token ? token.slice(0, 4) + "\u2026" + token.slice(-4) : null,
    tokenFile: tokenFile(),
    stateDir: stateDir(),
  };
}

/** Start detached so the gateway outlives this plugin's activation. */
export function startGateway({ dir = DEFAULT_DIR, port = DEFAULT_PORT, host, timeoutMs, maxBytes, token, browserHeadless, dangerPolicy, cursorIndicator } = {}) {
  dir = resolveGatewayDir(dir);
  ensureDir();
  if (token) writeToken(token);
  else if (!readToken()) writeToken(null);
  syncBridgeOverride(readToken());
  const env = { ...process.env, DSH_MCP_PORT: String(port) };
  env.DSH_MCP_DANGER_POLICY = String(dangerPolicy || "allow");
  // Only pass values the operator actually configured; the gateway keeps its own defaults otherwise.
  if (host) env.DSH_MCP_HOST = String(host);
  if (timeoutMs) env.DSH_MCP_TIMEOUT_MS = String(timeoutMs);
  if (maxBytes) env.DSH_MCP_MAX_BYTES = String(maxBytes);
  if (browserHeadless) env.DSH_MCP_BROWSER_HEADLESS = "1";
  env.DSH_MCP_CURSOR_INDICATOR = cursorIndicator === false ? "0" : "1";
  // Prefer a system Node.js: running server.js on the DSH exe keeps DSH's
  // install folder locked, which stops DSH from installing its own updates.
  const runtime = findSystemNode() || process.execPath;
  if (runtime !== process.execPath) delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(runtime, ["server.js"], {
    cwd: dir,
    env,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
  if (child.pid) writePid(child.pid);
  return { started: true, pid: child.pid ?? null, dir, port, host: host || null };
}

export async function stopGateway(port = DEFAULT_PORT) {
  const pid = readPid();
  let killed = false;
  // Ask the gateway to stop itself first, so it can kill its background job
  // trees; fall through to the hard kill if it does not go down in time.
  const token = readToken();
  if (token && await probePort(port)) {
    try {
      await fetch("http://127.0.0.1:" + port + "/shutdown", { method: "POST", headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(2000) });
      for (let i = 0; i < 20 && await probePort(port, 300); i += 1) await new Promise((r) => setTimeout(r, 150));
    } catch {}
  }
  if (isAlive(pid)) {
    try {
      process.kill(pid, "SIGKILL");
      killed = true;
    } catch {}
  }
  // A stale or missing pid must not leave the port held: stop whoever owns it.
  if (!killed || await probePort(port)) {
    const owner = findPortOwner(port);
    if (owner && owner !== pid && isAlive(owner)) {
      try {
        process.kill(owner, "SIGKILL");
        killed = true;
      } catch {}
    }
  }
  clearPid();
  // Closing a listener is not instant; poll before declaring the stop failed.
  let stillUp = await probePort(port);
  for (let i = 0; i < 20 && stillUp; i += 1) {
    await new Promise((r) => setTimeout(r, 150));
    stillUp = await probePort(port);
  }
  return { stopped: !stillUp, killedPid: killed ? pid : null, stillListening: stillUp };
}
