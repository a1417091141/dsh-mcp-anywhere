import { spawn, spawnSync } from "node:child_process";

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
export function decode(buffer) {
  // A capped buffer (maxBytes, or a job tail that dropped its oldest chunks)
  // can start or end in the middle of a UTF-8 character. Judge the encoding
  // on the whole characters only, or one cut character sends perfectly good
  // UTF-8 output down the GBK path and garbles all of it.
  const core = utf8Core(buffer);
  const utf8 = UTF8.decode(core);
  if (!utf8.includes("\uFFFD") || !GBK) return utf8;
  return GBK.decode(buffer);
}

/** The buffer without a leading run of continuation bytes or a trailing
 * incomplete multi-byte sequence: the largest slice a cut could not break. */
export function utf8Core(buffer) {
  let start = 0;
  while (start < buffer.length && start < 3 && (buffer[start] & 0xc0) === 0x80) start++;
  let end = buffer.length;
  // Walk back over at most 3 continuation bytes to the last lead byte.
  let i = end - 1;
  while (i >= start && end - i <= 3 && (buffer[i] & 0xc0) === 0x80) i--;
  if (i >= start) {
    const b = buffer[i];
    const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
    if (need > 1 && end - i < need) end = i;
  }
  return start === 0 && end === buffer.length ? buffer : buffer.subarray(start, end);
}

const SHELLS = {
  cmd: (cmd) => ({ file: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", cmd] }),
  bash: (cmd) => ({ file: process.env.DSH_MCP_BASH || "bash.exe", args: ["-lc", cmd] }),
  powershell: (cmd) => ({ file: "powershell.exe", args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", cmd] }),
};

/** Kill the child and, on Windows, its whole process tree: cmd.exe alone
 * dying would leave grandchildren (node, browsers, build tools) running. */
function killTree(child, { sync = false } = {}) {
  if (sync && process.platform === "win32" && child.pid) {
    // Exit path: the event loop will not run again, so wait for taskkill.
    try { spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 5000 }); } catch {}
    try { child.kill("SIGKILL"); } catch {}
    return;
  }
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

/* ---------- Background jobs ----------
 * Many MCP clients give up on a single call after a minute or two. A
 * background job returns a jobId at once; the client polls job_status for the
 * output tail and exit code, and can stop it with job_kill. Output is kept in
 * a bounded buffer per stream; finished jobs are forgotten after an hour. */
const jobs = new Map();
const JOB_KEEP_MS = 60 * 60 * 1000;
const JOB_MAX = 50;

function sweepJobs() {
  const now = Date.now();
  for (const [id, j] of jobs) if (j.endedAt && now - j.endedAt > JOB_KEEP_MS) jobs.delete(id);
}

export function startJob(command, opts) {
  sweepJobs();
  const running = [...jobs.values()].filter((j) => !j.endedAt).length;
  if (running >= JOB_MAX) throw new Error("too many background jobs running (" + running + "); kill some with job_kill first");
  const build = SHELLS[opts.shell || "cmd"];
  if (!build) throw new Error('unknown shell; use "cmd", "bash" or "powershell"');
  const { file, args } = build(command);
  const id = "job-" + Date.now().toString(36) + "-" + Math.floor(Math.random() * 1e6).toString(36);
  const cap = opts.maxBytes || 1024 * 1024;
  const job = { id, command, shell: opts.shell || "cmd", cwd: opts.cwd, startedAt: Date.now(), endedAt: null, exitCode: null, timedOut: false, killed: false, out: [], outBytes: 0, err: [], errBytes: 0, dropped: 0 };
  const child = spawn(file, args, { cwd: opts.cwd, env: { ...process.env, ...(opts.env || {}) }, windowsHide: true, shell: false });
  job.child = child;
  job.pid = child.pid;
  // Keep the newest `cap` bytes of each stream; the tail is what a poller wants.
  const keep = (key, sizeKey, chunk) => {
    job[key].push(chunk);
    job[sizeKey] += chunk.length;
    while (job[sizeKey] > cap && job[key].length > 1) { const d = job[key].shift(); job[sizeKey] -= d.length; job.dropped += d.length; }
  };
  child.stdout.on("data", (c) => keep("out", "outBytes", c));
  child.stderr.on("data", (c) => keep("err", "errBytes", c));
  const limit = opts.timeoutMs || 3600000;
  job.timer = setTimeout(() => { job.timedOut = true; killTree(child); }, limit);
  job.timer.unref?.();
  child.on("error", (e) => { keep("err", "errBytes", Buffer.from("\n" + e.message, "utf8")); if (!job.endedAt) { job.endedAt = Date.now(); clearTimeout(job.timer); } });
  child.on("close", (code) => { job.exitCode = code; job.endedAt = Date.now(); clearTimeout(job.timer); });
  jobs.set(id, job);
  return { jobId: id, pid: job.pid, shell: job.shell, startedAt: new Date(job.startedAt).toISOString(), timeoutMs: limit };
}

function tail(buffers, maxChars) {
  const s = decode(Buffer.concat(buffers));
  return s.length > maxChars ? { text: s.slice(-maxChars), cut: true } : { text: s, cut: false };
}

export function jobStatus(id, { tailChars = 8000 } = {}) {
  sweepJobs();
  const j = jobs.get(id);
  if (!j) throw new Error("no such job (finished jobs are kept for 1 hour): " + id);
  const o = tail(j.out, tailChars);
  const e = tail(j.err, tailChars);
  return {
    jobId: j.id, command: j.command, pid: j.pid, running: !j.endedAt, exitCode: j.exitCode, timedOut: j.timedOut, killed: j.killed,
    startedAt: new Date(j.startedAt).toISOString(), endedAt: j.endedAt ? new Date(j.endedAt).toISOString() : null,
    durationMs: (j.endedAt || Date.now()) - j.startedAt,
    stdout: o.text, stderr: e.text, truncated: o.cut || e.cut || j.dropped > 0,
  };
}

export function listJobs() {
  sweepJobs();
  return [...jobs.values()].map((j) => ({ jobId: j.id, command: j.command.length > 120 ? j.command.slice(0, 120) + "…" : j.command, running: !j.endedAt, exitCode: j.exitCode, startedAt: new Date(j.startedAt).toISOString() }));
}

/** Kill every running background job's process tree. Called when the
 * gateway stops so long jobs do not outlive it as orphans. */
export function killAllJobs({ sync = false } = {}) {
  let n = 0;
  for (const j of jobs.values()) {
    if (j.endedAt || j.killed) continue;
    j.killed = true;
    clearTimeout(j.timer);
    killTree(j.child, { sync });
    n++;
  }
  return n;
}

export function killJob(id) {
  const j = jobs.get(id);
  if (!j) throw new Error("no such job: " + id);
  if (j.endedAt) return { jobId: id, alreadyFinished: true, exitCode: j.exitCode };
  j.killed = true;
  killTree(j.child);
  return { jobId: id, killed: true };
}
