// Self-update: check GitHub Releases for a newer version and, on request,
// hand the actual file swap to a detached script so it can stop the gateway
// and the host, replace the package files, and bring everything back.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { stateDir } from "./gateway.js";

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
  const asset = (rel.assets || []).find((a) => /\.tgz$/i.test(a.name)) || (rel.assets || [])[0] || null;
  const info = {
    current,
    latest: String(rel.tag_name || "").replace(/^v/, ""),
    tag: rel.tag_name || "",
    assetUrl: asset ? asset.browser_download_url : null,
    assetName: asset ? asset.name : null,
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
    'const DIR = process.env.STATE_DIR, PLUGIN = process.env.PLUGIN_DIR;',
    'const log = (m) => { try { fs.appendFileSync(path.join(DIR, "update-log.txt"), new Date().toISOString() + " " + m + "\\n"); } catch {} };',
    'const sleep = (ms) => new Promise((r) => setTimeout(r, ms));',
    'function killPort(port) { try { const out = execSync("netstat -ano -p TCP", { encoding: "utf8" }); const pids = new Set(); for (const line of out.split(/\\r?\\n/)) { if (new RegExp("[:.]" + port + "\\s").test(line) && /LISTENING/i.test(line)) { const pid = line.trim().split(/\\s+/).pop(); if (/^\\d+$/.test(pid)) pids.add(pid); } } for (const pid of pids) { try { execSync("taskkill /PID " + pid + " /F"); } catch {} } } catch {} }',
    'function listenerPid(port) { try { const out = execSync("netstat -ano -p TCP", { encoding: "utf8" }); for (const line of out.split(/\\r?\\n/)) { if (new RegExp("[:.]" + port + "\\s").test(line) && /LISTENING/i.test(line)) { const pid = line.trim().split(/\\s+/).pop(); if (/^\\d+$/.test(pid)) return pid; } } } catch {} return null; }',
    '(async () => {',
    '  try {',
    '    log("update start " + process.env.UPDATE_TAG);',
    '    await sleep(2500);',
    '    const tgz = path.join(DIR, "update.tgz"), staging = path.join(DIR, "update-staging");',
    '    const res = await fetch(process.env.UPDATE_URL, { headers: { "user-agent": "dsh-mcp-anywhere-updater" } });',
    '    if (!res.ok) throw new Error("download HTTP " + res.status);',
    '    fs.writeFileSync(tgz, Buffer.from(await res.arrayBuffer()));',
    '    log("downloaded " + fs.statSync(tgz).size + " bytes");',
    '    fs.rmSync(staging, { recursive: true, force: true }); fs.mkdirSync(staging, { recursive: true });',
    '    execSync(\'tar -xzf "\' + tgz + \'" -C "\' + staging + \'"\', { stdio: "ignore" });',
    '    if (!fs.existsSync(path.join(staging, "package.json"))) throw new Error("bad package: no package.json");',
    '    killPort(process.env.UPDATE_PORT);',
    '    const blender = listenerPid(9877);',
    '    try { const rows = execSync(\'tasklist /FI "IMAGENAME eq DeepSeek Harness.exe" /FO CSV /NH\', { encoding: "utf8" }); for (const row of rows.split(/\\r?\\n/)) { const m = row.match(/"(\\d+)"/g); if (!m || m.length < 1) continue; const pid = m[0].replace(/"/g, ""); if (blender && pid === blender) continue; try { execSync("taskkill /PID " + pid + " /T /F"); } catch {} } } catch {}',
    '    await sleep(2000);',
    '    let rc = 0; try { execSync(\'robocopy "\' + staging + \'" "\' + PLUGIN + \'" /E /XD .git /NFL /NDL /NJH /NJS\', { stdio: "ignore" }); } catch (e) { rc = e.status || 0; }',
    '    if (rc >= 8) throw new Error("robocopy rc=" + rc);',
    '    log("files replaced rc=" + rc);',
    '    const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1", DSH_MCP_PORT: String(process.env.UPDATE_PORT), DSH_MCP_ROOT: process.env.UPDATE_ROOT };',
    '    const child = spawn(process.env.UPDATE_EXE, ["server.js"], { cwd: process.env.UPDATE_SERVER_DIR, env, detached: true, stdio: "ignore" });',
    '    child.unref();',
    '    try { fs.writeFileSync(path.join(DIR, "gateway.pid"), String(child.pid)); } catch {}',
    '    log("gateway restarted pid " + child.pid);',
    '    await sleep(1500);',
    '    try { spawn("explorer.exe", [process.env.UPDATE_EXE], { detached: true, stdio: "ignore" }).unref(); } catch {}',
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
    const health = await fetch("http://127.0.0.1:" + (settings.port || 8787) + "/health", { signal: AbortSignal.timeout(2000) }).then((r) => r.json());
    if (health && health.root) root = health.root;
  } catch { /* gateway down: fall back to the home dir */ }
  const script = join(dir, "update-apply.cjs");
  writeFileSync(script, updaterSource());
  const child = spawn(process.execPath, [script], {
    detached: true,
    stdio: "ignore",
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      UPDATE_URL: info.assetUrl,
      UPDATE_TAG: info.tag,
      UPDATE_PORT: String(settings.port || 8787),
      UPDATE_SERVER_DIR: settings.dir || join(pluginRoot, "server"),
      UPDATE_ROOT: root,
      UPDATE_EXE: process.execPath,
      PLUGIN_DIR: pluginRoot,
      STATE_DIR: dir,
    },
  });
  child.unref();
  return { updating: true, to: info.latest };
}

export { pluginRoot };
