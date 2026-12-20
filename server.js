import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./src/gateway/config.js";
import { createApp } from "./src/gateway/fsx-server.js";
import { killAllJobs } from "./src/gateway/exec.js";

const config = loadConfig();
const errorLog = config.stateDir ? join(config.stateDir, "gateway-errors.log") : null;

/** stderr plus a small file in the state dir: a hidden gateway has no console. */
function logError(kind, err) {
  const line = new Date().toISOString() + " [" + kind + "] " + ((err && err.stack) || String(err)) + "\n";
  try { process.stderr.write(line); } catch {}
  if (errorLog) { try { appendFileSync(errorLog, line); } catch {} }
}

let stopping = false;
/** Stop listening, kill background jobs (whole process trees), then exit. */
function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  try { killAllJobs({ sync: true }); } catch {}
  try { if (v6Listener) v6Listener.close(); } catch {}
  try { listener.close(() => process.exit(code)); } catch { process.exit(code); }
  setTimeout(() => process.exit(code), 3000).unref();
}

// A stray rejected promise (a tool handler, a socket) must not take the
// remote-control gateway down: log it and keep serving.
process.on("unhandledRejection", (reason) => logError("unhandledRejection", reason));

// An uncaught exception may leave state half-updated. One-off throws are
// logged and the gateway keeps serving (it is often the only way back into
// this PC); a burst means something is really broken, so exit cleanly and
// let the launcher's crash-restart (start-gateway.bat) bring it back.
const crashTimes = [];
process.on("uncaughtException", (err) => {
  logError("uncaughtException", err);
  const now = Date.now();
  crashTimes.push(now);
  while (crashTimes.length && now - crashTimes[0] > 60000) crashTimes.shift();
  if (crashTimes.length >= 5) {
    logError("fatal", "5 uncaught exceptions within 60 s; shutting down");
    shutdown(1);
  }
});

const app = createApp(config, { onShutdown: () => shutdown(0) });
let v6Listener = null;
const listener = app.listen(config.port, config.host, () => {
  const line = [
    "dsh-mcp-anywhere up",
    "  url    http://" + (config.host.includes(":") ? "[" + config.host + "]" : config.host) + ":" + config.port + "/mcp",
    "  token  " + (config.token.length > 8 ? config.token.slice(0, 4) + "\u2026" + config.token.slice(-4) : "****") + "  (" + config.tokenSource + ")",
    "  root   " + config.root,
    "  dsh    " + config.dshExe + "  profile=" + config.dshProfile,
  ];
  // stdout only: keep the token out of any file log.
  process.stdout.write(line.join("\n") + "\n");
});
// The main listener failing (port in use, bad host) is fatal: without it the
// process would linger serving nothing.
listener.on("error", (e) => { logError("listen", e); shutdown(1); });

// Pair the IPv4 listener with its IPv6 twin on the same port, so the gateway
// answers on both stacks: loopback 127.0.0.1 -> ::1 (tunnels that dial
// "localhost" may resolve either), wildcard 0.0.0.0 -> :: (networks with
// public IPv6 but no public IPv4 can still reach it directly).
const v6Host = { "127.0.0.1": "::1", "0.0.0.0": "::" }[config.host];
if (v6Host) {
  try {
    v6Listener = app.listen({ port: config.port, host: v6Host, ipv6Only: true }, () => {
      process.stdout.write("dsh-mcp-anywhere ipv6 listening on [" + v6Host + "]:" + config.port + "\n");
    });
    v6Listener.on("error", () => { v6Listener = null; });
  } catch { v6Listener = null; }
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
// Windows: Ctrl+Break, and closing the console window (start-gateway.bat).
process.on("SIGHUP", () => shutdown(0));
if (process.platform === "win32") process.on("SIGBREAK", () => shutdown(0));
// Last resort for any other exit path: synchronously kill job trees.
process.on("exit", () => { try { killAllJobs({ sync: true }); } catch {} });
