import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const APP = { name: "dsh-mcp-anywhere", version: "1.5.2" };

const STATE_DIR = process.env.DSH_MCP_STATE_DIR || join(homedir(), ".dsh", "dsh-mcp-anywhere");

function ensureStateDir() {
  if (!existsSync(STATE_DIR)) mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  return STATE_DIR;
}

/** Token resolution order: env var, then persisted file, then a fresh generated one. */
export function resolveToken() {
  const fromEnv = process.env.DSH_MCP_TOKEN?.trim();
  if (fromEnv) return { token: fromEnv, source: "env" };
  const file = join(ensureStateDir(), "token.txt");
  if (existsSync(file)) {
    const saved = readFileSync(file, "utf8").trim();
    if (saved.length > 0) return { token: saved, source: "file" };
  }
  const token = randomBytes(32).toString("base64url");
  writeFileSync(file, token + "\n", { mode: 0o600 });
  return { token, source: "generated" };
}

export function loadConfig() {
  const { token, source } = resolveToken();
  return {
    name: APP.name,
    version: APP.version,
    host: process.env.DSH_MCP_HOST || "0.0.0.0",
    port: Number(process.env.DSH_MCP_PORT || 8787),
    token,
    tokenSource: source,
    /** High-risk tool policy from the panel: allow | prompt | deny (null = keep the persisted/live value). */
    dangerPolicy: process.env.DSH_MCP_DANGER_POLICY || null,
    tokenFile: join(STATE_DIR, "token.txt"),
    stateDir: ensureStateDir(),
    /** Working directory for relative paths and shell commands. */
    root: process.env.DSH_MCP_ROOT || homedir(),
    /** DSH executable; the .cmd shim is not used because spawning it mangles paths. */
    dshExe: process.env.DSH_MCP_DSH_EXE || (process.execPath.toLowerCase().includes("deepseek harness") ? process.execPath : "D:\\DeepSeek Harness\\DeepSeek Harness.exe"),
    dshCli:
      process.env.DSH_MCP_DSH_CLI ||
      join(dirname(process.env.DSH_MCP_DSH_EXE || (process.execPath.toLowerCase().includes("deepseek harness") ? process.execPath : "D:\\DeepSeek Harness\\DeepSeek Harness.exe")), "resources", "app.asar", "dsh", "node_modules", "@deepseek-ai", "dsh-desktop-host", "lib", "cli.js"),
    dshProfile: process.env.DSH_MCP_DSH_PROFILE || "headless",
    /** Per-command / per-task wall clock ceiling. */
    timeoutMs: Number(process.env.DSH_MCP_TIMEOUT_MS || 120000),
    maxBytes: Number(process.env.DSH_MCP_MAX_BYTES || 1024 * 1024),
    /** Controlled browser: always the system default (first available
     * Chromium). The only panel option is headless on/off. */
    browser: {
      headless: process.env.DSH_MCP_BROWSER_HEADLESS === "1",
    },
    /** Overlay ring + name tag on the cursor while an agent drives input. */
    cursorIndicator: process.env.DSH_MCP_CURSOR_INDICATOR !== "0",
  };
}
