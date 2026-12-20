import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { stateDir } from "./gateway.js";
import { findSystemNode, isPlainNode } from "./node-runtime.js";

/**
 * Boot autostart: a Windows scheduled task that launches the gateway at
 * logon, without needing DSH to be opened first. The task runs a hidden
 * VBScript launcher (no console window) that runs a .cmd shim; the .cmd
 * sets the env and runs server.js on a system Node.js when one is on PATH,
 * else on DSH's bundled node.exe, else on the host runtime (with
 * ELECTRON_RUN_AS_NODE). Env must be set inside the .cmd: WScript.Shell Environment
 * values do not reach the child process, which made the DSH GUI open.
 */
const TASK_NAME = "DshMcpAnywhereBoot";

function shimPath() {
  return join(stateDir(), "boot-start.vbs");
}

function writeShim(settings) {
  const dir = stateDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Prefer a system Node.js: running from DSH's install folder (its exe or
  // its bundled node.exe) locks that folder and blocks DSH's own updates.
  // Next, DSH's bundled node.exe: the DSH GUI exe ignores
  // ELECTRON_RUN_AS_NODE when launched cold, opening the DSH window.
  const bundledNode = join(dirname(process.execPath), "resources", "runtime", "primary-runtime", "dependencies", "node", "bin", "node.exe");
  const runtime = findSystemNode() || (existsSync(bundledNode) ? bundledNode : process.execPath);
  const env = [];
  if (!isPlainNode(runtime)) env.push(["ELECTRON_RUN_AS_NODE", "1"]);
  env.push(
    ["DSH_MCP_PORT", settings.port],
    ["DSH_MCP_HOST", settings.host],
    ["DSH_MCP_TIMEOUT_MS", settings.timeoutMs],
    ["DSH_MCP_MAX_BYTES", settings.maxBytes],
    ["DSH_MCP_DANGER_POLICY", settings.dangerPolicy],
    ["DSH_MCP_CURSOR_INDICATOR", settings.cursorIndicator === false ? "0" : "1"],
  );
  if (settings.browserHeadless) env.push(["DSH_MCP_BROWSER_HEADLESS", "1"]);
  const cmdPath = join(dir, "boot-start.cmd");
  const cmd = [
    "@echo off",
    ...env.map(([k, v]) => "set " + k + "=" + v),
    'cd /d "' + settings.dir + '"',
    '"' + runtime + '" server.js',
  ];
  writeFileSync(cmdPath, cmd.join("\r\n") + "\r\n");
  const vbs = [
    'Set sh = CreateObject("WScript.Shell")',
    'sh.Run "cmd /c ""' + cmdPath + '""", 0, False',
  ];
  writeFileSync(shimPath(), vbs.join("\r\n") + "\r\n");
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
