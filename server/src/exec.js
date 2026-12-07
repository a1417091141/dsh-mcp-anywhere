import { spawn } from "node:child_process";

const UTF8 = new TextDecoder("utf-8", { fatal: false });
const GBK = (() => {
  try { return new TextDecoder("gbk"); } catch { return null; }
})();

/**
 * Windows tools still emit GBK; a strict utf8 decode turns that into U+FFFD.
 * Prefer utf8, fall back to gbk only when the bytes are clearly not utf8.
 */
function decode(buffer) {
  const utf8 = UTF8.decode(buffer);
  if (!utf8.includes("\uFFFD") || !GBK) return utf8;
  return GBK.decode(buffer);
}

const SHELLS = {
  cmd: (cmd) => ({ file: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", cmd] }),
  bash: (cmd) => ({ file: process.env.DSH_MCP_BASH || "bash.exe", args: ["-lc", cmd] }),
  powershell: (cmd) => ({ file: "powershell.exe", args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", cmd] }),
};

/**
 * Run one command in a fresh child process. Output is capped at maxBytes so a
 * chatty command cannot blow up the MCP response.
 */
export function runProcess(file, args, { cwd, timeoutMs, maxBytes, env }) {
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      cwd,
      env: { ...process.env, ...env },
      windowsHide: true,
      shell: false,
    });
    let out = "";
    let err = "";
    let truncated = false;
    let timedOut = false;
    const cap = (chunk, current) => {
      if (current.length >= maxBytes) { truncated = true; return current; }
      const next = current + decode(chunk);
      if (next.length > maxBytes) { truncated = true; return next.slice(0, maxBytes); }
      return next;
    };
    child.stdout.on("data", (c) => { out = cap(c, out); });
    child.stderr.on("data", (c) => { err = cap(c, err); });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    const finish = (exitCode) => {
      clearTimeout(timer);
      resolve({ exitCode, stdout: out, stderr: err, truncated, timedOut });
    };
    child.on("error", (e) => finish(null, (err += "\n" + e.message)));
    child.on("close", finish);
  });
}

export async function runShell(command, opts) {
  const build = SHELLS[opts.shell || "cmd"];
  if (!build) throw new Error('unknown shell; use "cmd", "bash" or "powershell"');
  const { file, args } = build(command);
  const started = Date.now();
  const result = await runProcess(file, args, opts);
  return { ...result, shell: opts.shell || "cmd", command, durationMs: Date.now() - started };
}
