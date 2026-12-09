import { spawn } from "node:child_process";

const UTF8 = new TextDecoder("utf-8", { fatal: false });
const GBK = (() => {
  try { return new TextDecoder("gbk"); } catch { return null; }
})();

/**
 * Windows tools still emit GBK; a strict utf8 decode turns that into U+FFFD.
 * Prefer utf8, fall back to gbk only when the bytes are clearly not utf8.
 * This must run on the COMPLETE output: decoding chunk by chunk mangles any
 * multi-byte character that happens to straddle a chunk boundary.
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

/** Kill the child and, on Windows, its whole process tree: cmd.exe alone
 * dying would leave grandchildren (node, browsers, build tools) running. */
function killTree(child) {
  if (process.platform === "win32" && child.pid) {
    try {
      const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      killer.on("error", () => { try { child.kill("SIGKILL"); } catch {} });
      // If taskkill itself stalls, still force the direct child down.
      setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 3000).unref?.();
      return;
    } catch {}
  }
  try { child.kill("SIGKILL"); } catch {}
}

/**
 * Run one command in a fresh child process. Output is capped at maxBytes so a
 * chatty command cannot blow up the MCP response. Chunks are accumulated as
 * raw bytes and decoded once at the end (see decode()).
 */
export function runProcess(file, args, { cwd, timeoutMs, maxBytes, env }) {
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      cwd,
      env: { ...process.env, ...env },
      windowsHide: true,
      shell: false,
    });
    const outChunks = [];
    const errChunks = [];
    let outBytes = 0;
    let errBytes = 0;
    let truncated = false;
    let timedOut = false;
    const push = (chunks, size, chunk) => {
      if (size >= maxBytes) { truncated = true; return size; }
      const room = maxBytes - size;
      if (chunk.length > room) { chunks.push(chunk.subarray(0, room)); truncated = true; return maxBytes; }
      chunks.push(chunk);
      return size + chunk.length;
    };
    child.stdout.on("data", (c) => { outBytes = push(outChunks, outBytes, c); });
    child.stderr.on("data", (c) => { errBytes = push(errChunks, errBytes, c); });
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    const finish = (exitCode) => {
      clearTimeout(timer);
      resolve({ exitCode, stdout: decode(Buffer.concat(outChunks)), stderr: decode(Buffer.concat(errChunks)), truncated, timedOut });
    };
    child.on("error", (e) => {
      errChunks.push(Buffer.from("\n" + e.message, "utf8"));
      finish(null);
    });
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
