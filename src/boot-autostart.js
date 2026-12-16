import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "./gateway.js";

/**
 * Boot autostart: a Windows scheduled task that launches the gateway at
 * logon, without needing DSH to be opened first. The task runs a hidden
 * VBScript launcher (no console window) that sets the same env the panel
 * start uses and runs server.js on the host runtime
 * (ELECTRON_RUN_AS_NODE when the host is the DSH Electron binary).
 */
const TASK_NAME = "DshMcpAnywhereBoot";

function shimPath() {
  return join(stateDir(), "boot-start.vbs");
}

function writeShim(settings) {
  const dir = stateDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const env = [
    ["ELECTRON_RUN_AS_NODE", "1"],
    ["DSH_MCP_PORT", settings.port],
    ["DSH_MCP_HOST", settings.host],
    ["DSH_MCP_TIMEOUT_MS", settings.timeoutMs],
    ["DSH_MCP_MAX_BYTES", settings.maxBytes],
    ["DSH_MCP_DANGER_POLICY", settings.dangerPolicy],
    ["DSH_MCP_CURSOR_INDICATOR", settings.cursorIndicator === false ? "0" : "1"],
  ];
  if (settings.browserHeadless) env.push(["DSH_MCP_BROWSER_HEADLESS", "1"]);
  // Env vars must be set by cmd, not WScript.Shell Environment: the latter
  // does not reach the child, so ELECTRON_RUN_AS_NODE was lost and the DSH
  // GUI opened at logon instead of the gateway.
  const sets = env.map(([k, v]) => "set " + k + "=" + v).join("&& ");
  const lines = [
    'Set sh = CreateObject("WScript.Shell")',
    'sh.CurrentDirectory = "' + settings.dir.replace(/"/g, '""') + '"',
    'sh.Run "cmd /c ' + sets + '&& ""' + process.execPath.replace(/"/g, '""') + '"" server.js", 0, False',
  ];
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
        "/TR", 'wscript.exe "' + shimPath() + '"',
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
