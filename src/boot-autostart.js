import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "./gateway.js";

/**
 * Boot autostart: a Windows scheduled task that launches the gateway at
 * logon, without needing DSH to be opened first. The task runs a small
 * .cmd shim in the state dir that sets the same env the panel start uses
 * and runs server.js on the host runtime (ELECTRON_RUN_AS_NODE when the
 * host is the DSH Electron binary).
 */
const TASK_NAME = "DshMcpAnywhereBoot";

function shimPath() {
  return join(stateDir(), "boot-start.cmd");
}

function writeShim(settings) {
  const dir = stateDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lines = [
    "@echo off",
    "set ELECTRON_RUN_AS_NODE=1",
    "set DSH_MCP_PORT=" + settings.port,
    "set DSH_MCP_HOST=" + settings.host,
    "set DSH_MCP_TIMEOUT_MS=" + settings.timeoutMs,
    "set DSH_MCP_MAX_BYTES=" + settings.maxBytes,
    "set DSH_MCP_DANGER_POLICY=" + settings.dangerPolicy,
    "set DSH_MCP_CURSOR_INDICATOR=" + (settings.cursorIndicator === false ? "0" : "1"),
  ];
  if (settings.browserHeadless) lines.push("set DSH_MCP_BROWSER_HEADLESS=1");
  lines.push('cd /d "' + settings.dir + '"');
  lines.push('"' + process.execPath + '" server.js');
  writeFileSync(shimPath(), lines.join("\r\n") + "\r\n");
}

function schtasks(args) {
  return execFileSync("schtasks.exe", args, { encoding: "utf8", windowsHide: true });
}

/** Create or remove the logon task to match the setting. Returns true on success. */
export function applyBootAutostart(settings) {
  if (process.platform !== "win32") return false;
  try {
    if (settings.bootAutostart) {
      writeShim(settings);
      schtasks([
        "/Create", "/F",
        "/TN", TASK_NAME,
        "/TR", '"' + shimPath() + '"',
        "/SC", "ONLOGON",
        "/RL", "LIMITED",
      ]);
    } else {
      try { schtasks(["/Delete", "/F", "/TN", TASK_NAME]); } catch { /* not present */ }
    }
    return true;
  } catch {
    return false;
  }
}
