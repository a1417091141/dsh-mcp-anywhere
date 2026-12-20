// Self-update: check GitHub Releases for a newer version and, on request,
// hand the actual file swap to a detached script so it can stop the gateway
// and the host, replace the package files, and bring everything back.
// The script is launched through WMI (Win32_Process.Create) so it lives
// outside the host's process tree — a plain child would be killed together
// with the host when the swap stops DSH.
import { readFileSync, writeFileSync, mkdirSync, statSync, appendFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { stateDir, resolveGatewayDir, readToken } from "./gateway.js";

const REPO = "a1417091141/dsh-mcp-anywhere";
const pluginRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

export function currentVersion() {
  try {
    return JSON.parse(readFileSync(join(pluginRoot, "package.json"), "utf8")).version || "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function cacheFile() {
  return join(stateDir(), "update-check.json");
}

export function readUpdateCache() {
  try {
    return JSON.parse(readFileSync(cacheFile(), "utf8"));
  } catch {
    return null;
  }
}

function cmpVer(a, b) {
  const pa = String(a).replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

export function updateInfo() {
  const current = currentVersion();
  const cache = readUpdateCache();
  if (!cache) return { current, latest: null, available: false, checkedAt: null };
  return { ...cache, current, available: Boolean(cache.latest) && cmpVer(cache.latest, current) > 0 };
}

export async function checkUpdate() {
  const current = currentVersion();
  const res = await fetch("https://api.github.com/repos/" + REPO + "/releases/latest", {
    headers: { "user-agent": "dsh-mcp-anywhere-update-check", accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error("GitHub 返回 " + res.status);
  const rel = await res.json();
  const want = "dsh-mcp-anywhere-" + String(rel.tag_name || "").replace(/^v/, "") + ".tgz";
  const assets = rel.assets || [];
  const asset = assets.find((a) => a.name === want) || assets.find((a) => /\.tgz$/i.test(a.name) && !/-(npm|pnpm)\.tgz$/i.test(a.name)) || assets.find((a) => /\.tgz$/i.test(a.name)) || assets[0] || null;
  const info = {
    current,
    latest: String(rel.tag_name || "").replace(/^v/, ""),
    tag: rel.tag_name || "",
    assetUrl: asset ? asset.browser_download_url : null,
    assetName: asset ? asset.name : null,
    assetSize: asset ? asset.size || 0 : 0,
    checkedAt: Date.now(),
  };
  info.available = Boolean(info.latest) && cmpVer(info.latest, current) > 0;
  try {
    mkdirSync(stateDir(), { recursive: true });
    writeFileSync(cacheFile(), JSON.stringify(info, null, 2));
  } catch { /* the check result still returns */ }
  return info;
}

function updaterSource() {
  return [
    'const fs = require("fs"), path = require("path"), { execSync, spawn } = require("child_process");',
    'const log = (m) => { try { fs.appendFileSync(path.join(__dirname, "update-log.txt"), new Date().toISOString() + " " + m + "\\n"); } catch {} };',
    'let job;',
    'try { job = JSON.parse(fs.readFileSync(path.join(__dirname, "update-job.json"), "utf8")); } catch (e) { log("FAILED job parse: " + ((e && e.message) || String(e))); process.exit(1); }',
    'const DIR = job.stateDir, PLUGIN = job.pluginDir;',
    'const sleep = (ms) => new Promise((r) => setTimeout(r, ms));',
    'function killPort(port) { try { const out = execSync("netstat -ano -p TCP", { encoding: "utf8" }); const pids = new Set(); for (const line of out.split(/\\r?\\n/)) { if (new RegExp("[:.]" + port + "\\s").test(line) && /LISTENING/i.test(line)) { const pid = line.trim().split(/\\s+/).pop(); if (/^\\d+$/.test(pid)) pids.add(pid); } } for (const pid of pids) { try { execSync("taskkill /PID " + pid + " /F"); } catch {} } } catch {} }',
    'function listenerPid(port) { try { const out = execSync("netstat -ano -p TCP", { encoding: "utf8" }); for (const line of out.split(/\\r?\\n/)) { if (new RegExp("[:.]" + port + "\\s").test(line) && /LISTENING/i.test(line)) { const pid = line.trim().split(/\\s+/).pop(); if (/^\\d+$/.test(pid)) return pid; } } } catch {} return null; }',
    '(async () => {',
    '  try {',
    '    log("update start " + job.tag + " (updater pid " + process.pid + ")");',
    '    await sleep(2500);',
    '    const tgz = path.join(DIR, "update.tgz"), staging = path.join(DIR, "update-staging");',
    '    const sizeOk = () => { try { const s = fs.statSync(tgz).size; return job.size ? s >= job.size : s > 100000; } catch { return false; } };',
    '    let downloaded = false;',
    '    for (let round = 1; round <= 6 && !downloaded; round += 1) {',
    '      try { execSync(\'curl.exe -L -C - --retry 5 --retry-delay 3 --retry-all-errors --connect-timeout 20 -o "\' + tgz + \'" "\' + job.url + \'"\', { stdio: "ignore" }); } catch {}',
    '      downloaded = sizeOk();',
    '      if (!downloaded) { let s = 0; try { s = fs.statSync(tgz).size; } catch {} log("download round " + round + " incomplete, bytes " + s); await sleep(3000); }',
    '    }',
    '    if (!downloaded) { try { execSync(\'gh release download "\' + job.tag + \'" --repo "\' + job.repo + \'" --pattern "\' + (job.assetName || "*.tgz") + \'" --dir "\' + DIR + \'" --clobber\', { stdio: "ignore" }); const got = fs.readdirSync(DIR).find((f) => /\\.tgz$/i.test(f) && f !== "update.tgz"); if (got) fs.renameSync(path.join(DIR, got), tgz); downloaded = sizeOk(); } catch (e) { log("gh fallback failed " + ((e && e.message) || String(e))); } }',
    '    if (!downloaded) { try { const res = await fetch(job.url, { headers: { "user-agent": "dsh-mcp-anywhere-updater" } }); if (!res.ok) throw new Error("HTTP " + res.status); fs.writeFileSync(tgz, Buffer.from(await res.arrayBuffer())); downloaded = sizeOk(); } catch (e) { log("fetch fallback failed " + ((e && e.message) || String(e))); } }',
    '    if (!downloaded) throw new Error("download failed after all fallbacks");',
    '    log("downloaded " + fs.statSync(tgz).size + " bytes");',
    '    fs.rmSync(staging, { recursive: true, force: true }); fs.mkdirSync(staging, { recursive: true });',
    '    execSync(\'tar -xzf "\' + tgz + \'" -C "\' + staging + \'"\', { stdio: "ignore" });',
    '    if (!fs.existsSync(path.join(staging, "package.json")) && fs.existsSync(path.join(staging, "package", "package.json"))) { for (const e of fs.readdirSync(path.join(staging, "package"))) fs.renameSync(path.join(staging, "package", e), path.join(staging, e)); try { fs.rmSync(path.join(staging, "package"), { recursive: true, force: true }); } catch {} log("unwrapped package/ dir"); }',
    '    if (!fs.existsSync(path.join(staging, "package.json"))) throw new Error("bad package: no package.json");',
    '    killPort(job.port);',
    '    const blender = listenerPid(9877);',
    '    try { const rows = execSync(\'tasklist /FI "IMAGENAME eq DeepSeek Harness.exe" /FO CSV /NH\', { encoding: "utf8" }); for (const row of rows.split(/\\r?\\n/)) { const m = row.match(/"(\\d+)"/g); if (!m || m.length < 1) continue; const pid = m[0].replace(/"/g, ""); if (String(process.pid) === pid) continue; if (blender && pid === blender) continue; try { execSync("taskkill /PID " + pid + " /T /F"); } catch {} } } catch {}',
    '    await sleep(2000);',
'    let pnpmManaged = false;',
'    try { pnpmManaged = PLUGIN.includes(".pnpm") || fs.realpathSync(PLUGIN).includes(".pnpm") || fs.existsSync(path.join(PLUGIN, "node_modules", ".pnpm")); } catch {}',
'    const xdArgs = pnpmManaged ? "/XD .git node_modules" : "/XD .git";',
'    log("install kind: " + (pnpmManaged ? "pnpm-managed (deps preserved)" : "standalone (deps bundled)"));',
    '    let rc = 0; try { execSync(\'robocopy "\' + staging + \'" "\' + PLUGIN + \'" /E \' + xdArgs + \' /NFL /NDL /NJH /NJS\', { stdio: "ignore" }); } catch (e) { rc = e.status || 0; }',
    '    if (rc >= 8) throw new Error("robocopy rc=" + rc);',
    '    log("files replaced rc=" + rc);',
'    try { const legacy = path.join(PLUGIN, "server"); if (fs.existsSync(path.join(PLUGIN, "server.js")) && fs.existsSync(path.join(legacy, "server.js"))) { fs.rmSync(legacy, { recursive: true, force: true }); log("removed legacy server/ dir"); } } catch (e) { log("legacy cleanup failed " + ((e && e.message) || String(e))); }',
    '    const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1", DSH_MCP_PORT: String(job.port), DSH_MCP_ROOT: job.root };',
    '    const child = spawn(job.exe, ["server.js"], { cwd: job.serverDir, env, detached: true, stdio: "ignore" });',
    '    child.unref();',
    '    try { fs.writeFileSync(path.join(DIR, "gateway.pid"), String(child.pid)); } catch {}',
    '    log("gateway restarted pid " + child.pid);',
    '    await sleep(1500);',
    '    try { spawn("explorer.exe", [job.exe], { detached: true, stdio: "ignore" }).unref(); } catch {}',
    '    log("update done");',
    '  } catch (e) { log("FAILED " + ((e && e.message) || String(e))); }',
    '})();',
    '',
  ].join("\n");
}

export async function applyUpdate() {
  const info = updateInfo();
  if (!info.available || !info.assetUrl) throw new Error("没有可用的更新，或更新包缺失");
  const dir = stateDir();
  mkdirSync(dir, { recursive: true });
  let settings = {};
  try { settings = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")); } catch { /* defaults */ }
  let root = homedir();
  try {
    // /health only reports root to a caller with the token.
    const token = readToken();
    const health = await fetch("http://127.0.0.1:" + (settings.port || 8787) + "/health", { headers: token ? { Authorization: "Bearer " + token } : {}, signal: AbortSignal.timeout(2000) }).then((r) => r.json());
    if (health && health.root) root = health.root;
  } catch { /* gateway down: fall back to the home dir */ }
  const script = join(dir, "update-apply.cjs");
  writeFileSync(script, updaterSource());
  const job = {
    url: info.assetUrl,
    tag: info.tag,
    repo: REPO,
    size: info.assetSize || 0,
    assetName: info.assetName || "",
    port: settings.port || 8787,
    serverDir: settings.dir ? resolveGatewayDir(settings.dir) : pluginRoot,
    root,
    exe: process.execPath,
    pluginDir: pluginRoot,
    stateDir: dir,
  };
  writeFileSync(join(dir, "update-job.json"), JSON.stringify(job, null, 2));
  // Launch through WMI so the updater is NOT a child of this host process:
  // the swap kills the whole DSH process tree, and a tree child would die
  // with it before finishing (this exact failure hit the first test run).
  // A .cmd shim sets ELECTRON_RUN_AS_NODE — a WMI-created process does not
  // inherit this host's environment, and without the variable the DSH exe
  // would open a GUI window instead of running the script (second failure).
  const shim = join(dir, "update-apply.cmd");
  writeFileSync(shim, "@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n\"" + process.execPath + "\" \"" + script + "\"\r\n");
  // Start the shim hidden (a visible console window would linger on the
  // desktop after the update, as the first live run showed).
  const logFile = join(dir, "update-log.txt");
  const logSize = () => { try { return statSync(logFile).size; } catch { return 0; } };
  const before = logSize();
  const started = async () => {
    for (let i = 0; i < 20; i += 1) {
      await new Promise((r) => setTimeout(r, 500));
      if (logSize() > before) return true;
    }
    return false;
  };
  const note = (m) => { try { appendFileSync(logFile, new Date().toISOString() + " " + m + "\n"); } catch {} };
  const commandLine = "powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -Command " + "\"Start-Process -FilePath '" + shim + "' -WindowStyle Hidden\"";
  const ps = "Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '" + commandLine.replace(/'/g, "''") + "' } | Out-Null";
  const launcher = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { detached: true, stdio: "ignore" });
  launcher.unref();
  if (await started()) return { updating: true, to: info.latest };
  note("WMI launch produced no updater log in 10s, falling back to direct detached spawn");
  const direct = spawn(process.execPath, [script], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  direct.unref();
  if (await started()) return { updating: true, to: info.latest, fallback: true };
  note("FAILED updater did not start (WMI and direct spawn both silent)");
  throw new Error("更新器启动失败，请查看 update-log.txt");
}

export { pluginRoot, updaterSource };
