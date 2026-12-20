// Browser control tools: drive a real Chromium-family browser over CDP.
// The controlled instance owns its profile inside the gateway state dir, or -
// when the daily-profile option is on - opens the user's real user-data folder
// so the agent inherits their logins. Nothing is ever copied: Chromium ties a
// profile to a user-data dir, and only the same dir keeps cookies decryptable.
// If the daily folder cannot be used (browser already running, non-standard
// layout, no folder at all) the launch falls back to the gateway's own profile
// instead of failing: opening a page must never depend on the user's setup.
//
// Zero new dependencies: Node's global WebSocket speaks CDP directly.
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { runProcess } from "./exec.js";

const PF_DIR = process.env.ProgramFiles || "C:\\Program Files";
const PF86_DIR = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
// A plugin host may activate this server with a trimmed environment; fall back
// to the conventional per-user folders so profile paths never lose their drive.
const HOME_DIR = process.env.USERPROFILE || (process.env.HOMEDRIVE || "") + (process.env.HOMEPATH || "") || homedir();
const LA_DIR = process.env.LOCALAPPDATA || join(HOME_DIR, "AppData", "Local");
const RA_DIR = process.env.APPDATA || join(HOME_DIR, "AppData", "Roaming");

// Chromium-family browsers this gateway can drive over CDP, in preference
// order. exePaths are probed in order; userDataDir is the browser's real
// user-data folder, used directly for the daily-profile option (null when the
// layout is not the standard Chromium one). Mirrors src/browsers.js on the
// plugin side; keep the two in step.
const BROWSERS = [
  { id: "edge", displayPattern: "^Microsoft Edge$", exeName: "msedge.exe", exePaths: [join(PF86_DIR, "Microsoft\\Edge\\Application\\msedge.exe"), join(PF_DIR, "Microsoft\\Edge\\Application\\msedge.exe"), join(LA_DIR, "Microsoft\\Edge\\Application\\msedge.exe")], userDataDir: join(LA_DIR, "Microsoft\\Edge\\User Data") },
  { id: "chrome", displayPattern: "^Google Chrome$", exeName: "chrome.exe", exePaths: [join(PF_DIR, "Google\\Chrome\\Application\\chrome.exe"), join(PF86_DIR, "Google\\Chrome\\Application\\chrome.exe"), join(LA_DIR, "Google\\Chrome\\Application\\chrome.exe")], userDataDir: join(LA_DIR, "Google\\Chrome\\User Data") },
  { id: "brave", displayPattern: "^Brave$", exeName: "brave.exe", exePaths: [join(PF_DIR, "BraveSoftware\\Brave-Browser\\Application\\brave.exe"), join(PF86_DIR, "BraveSoftware\\Brave-Browser\\Application\\brave.exe"), join(LA_DIR, "BraveSoftware\\Brave-Browser\\Application\\brave.exe")], userDataDir: join(LA_DIR, "BraveSoftware\\Brave-Browser\\User Data") },
  { id: "vivaldi", displayPattern: "^Vivaldi$", exeName: "vivaldi.exe", exePaths: [join(LA_DIR, "Vivaldi\\Application\\vivaldi.exe"), join(PF_DIR, "Vivaldi\\Application\\vivaldi.exe"), join(PF86_DIR, "Vivaldi\\Application\\vivaldi.exe")], userDataDir: join(LA_DIR, "Vivaldi\\User Data") },
  { id: "opera", displayPattern: "^Opera( Stable)?$", exeName: "opera.exe", exePaths: [join(LA_DIR, "Programs\\Opera\\opera.exe"), join(PF_DIR, "Opera\\opera.exe"), join(PF86_DIR, "Opera\\opera.exe")], userDataDir: join(RA_DIR, "Opera Software\\Opera Stable") },
  { id: "opera-gx", displayPattern: "^Opera GX", exeName: "opera.exe", exePaths: [join(LA_DIR, "Programs\\Opera GX\\opera.exe"), join(PF_DIR, "Opera GX\\opera.exe")], userDataDir: join(RA_DIR, "Opera Software\\Opera GX Stable") },
  { id: "chrome-beta", displayPattern: "^Google Chrome Beta$", exeName: "chrome.exe", exePaths: [join(PF_DIR, "Google\\Chrome Beta\\Application\\chrome.exe"), join(PF86_DIR, "Google\\Chrome Beta\\Application\\chrome.exe"), join(LA_DIR, "Google\\Chrome Beta\\Application\\chrome.exe")], userDataDir: join(LA_DIR, "Google\\Chrome Beta\\User Data") },
  { id: "chrome-canary", displayPattern: "^Google Chrome Canary$", exeName: "chrome.exe", exePaths: [join(LA_DIR, "Google\\Chrome SxS\\Application\\chrome.exe"), join(PF_DIR, "Google\\Chrome SxS\\Application\\chrome.exe")], userDataDir: join(LA_DIR, "Google\\Chrome SxS\\User Data") },
  { id: "360x", displayPattern: "360极速浏览器X", exeName: "360ChromeX.exe", exePaths: [join(LA_DIR, "360ChromeX\\Chrome\\Application\\360ChromeX.exe"), join(PF86_DIR, "360\\360ChromeX\\Chrome\\Application\\360ChromeX.exe")], userDataDir: join(LA_DIR, "360ChromeX\\Chrome\\User Data") },
  { id: "360", displayPattern: "360极速浏览器(?!X)", exeName: "360chrome.exe", exePaths: [join(LA_DIR, "360Chrome\\Chrome\\Application\\360chrome.exe"), join(PF86_DIR, "360\\360Chrome\\Chrome\\Application\\360chrome.exe")], userDataDir: join(LA_DIR, "360Chrome\\Chrome\\User Data") },
  { id: "qq", displayPattern: "QQ浏览器", exeName: "QQBrowser.exe", exePaths: [join(PF86_DIR, "Tencent\\QQBrowser\\QQBrowser.exe"), join(PF_DIR, "Tencent\\QQBrowser\\QQBrowser.exe"), join(LA_DIR, "Tencent\\QQBrowser\\QQBrowser.exe")], userDataDir: join(LA_DIR, "Tencent\\QQBrowser\\User Data") },
];
const BROWSER_ORDER = BROWSERS.map((b) => b.id);
const BROWSER_BY_ID = Object.fromEntries(BROWSERS.map((b) => [b.id, b]));

const PORTS = [19333, 19334, 19335, 19336, 19337];

const state = {
  proc: null,
  port: 0,
  exe: null,
  conn: null,
  pages: new Map(), // targetId -> { targetId, sessionId, url, title, ctx }
  current: null, // targetId
  namedCtx: new Map(), // name -> browserContextId (isolated contexts)
  activeCtx: null, // active isolated context id; null = the persistent default context
  defaultCtxId: null, // the default context's id, learned from its first page
  elements: [], // last browser_read elements: { ref, x, y, tag }
  consoleLog: [], // { page, type, text }
  lastDialog: null,
  contexts: new Map(), // "sessionId|contextId" -> { sessionId, contextId, frameId, isDefault }
  iframes: new Map(), // iframe targetId -> sessionId (cross-origin frames are own targets)
  netLog: [], // recent network entries { method, url, type, status, mime, durationMs, failed }
  netPending: new Map(), // "sessionId|requestId" -> netLog entry still in flight
  emulate: null, // last Emulation overrides { metrics, userAgent }, reapplied on attach
  profileDir: null,
  downloadsDir: null,
};

class Cdp {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
    this.handlers = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (ev) => this.#onMessage(ev.data));
    this.ws.addEventListener("close", () => {
      for (const p of this.pending.values()) p.reject(new Error("browser connection closed"));
      this.pending.clear();
      if (state.conn === this) state.conn = null;
    });
  }
  #onMessage(data) {
    let msg;
    try { msg = JSON.parse(typeof data === "string" ? data : Buffer.from(data).toString("utf8")); } catch { return; }
    if (msg.id != null) {
      const p = this.pending.get(msg.id);
      if (p) {
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || "CDP error"));
        else p.resolve(msg.result);
      }
      return;
    }
    if (msg.method) {
      const key = (msg.sessionId || "") + "|" + msg.method;
      const hs = this.handlers.get(key) || this.handlers.get("|" + msg.method) || [];
      for (const h of hs) { try { h(msg.params || {}, msg.sessionId); } catch { /* ignore */ } }
    }
  }
  send(method, params = {}, sessionId, timeoutMs = 30000) {
    if (!this.ws || this.ws.readyState !== 1) return Promise.reject(new Error("browser is not connected"));
    const id = ++this.seq;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("CDP timeout: " + method)); }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.ws.send(JSON.stringify(payload));
    });
  }
  on(sessionId, method, handler) {
    const key = (sessionId || "") + "|" + method;
    if (!this.handlers.has(key)) this.handlers.set(key, []);
    this.handlers.get(key).push(handler);
  }
}

function browserSettings(config) {
  const b = (config && config.browser) || {};
  return { headless: !!b.headless };
}

// --- Registry fallback -----------------------------------------------------
// One PowerShell pass over the uninstall hives and App Paths, cached for the
// life of the process. Only runs when a standard-path probe missed, so
// custom install locations (any drive) are found without a disk search.
let regCache = null;
function registryScan() {
  if (regCache) return regCache;
  regCache = { apps: [], appPaths: {} };
  const ps = [
    "$ProgressPreference='SilentlyContinue'",
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
    "$keys = @('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*')",
    "$apps = @(Get-ItemProperty $keys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName } | ForEach-Object { [pscustomobject]@{ name = $_.DisplayName; icon = $_.DisplayIcon; uninst = $_.UninstallString } })",
    "$ap = @{}",
    "foreach ($hive in @('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths')) { Get-ChildItem $hive -ErrorAction SilentlyContinue | ForEach-Object { $v = (Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).'(default)'; if ($v) { $ap[$_.PSChildName.ToLower()] = $v } } }",
    "[pscustomobject]@{ apps = $apps; appPaths = $ap } | ConvertTo-Json -Compress -Depth 3",
  ].join("\n");
  try {
    const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
      timeout: 12000, windowsHide: true, encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
    });
    const data = JSON.parse(out.replace(/^\uFEFF/, ""));
    if (data && (Array.isArray(data.apps) || data.appPaths)) {
      regCache = { apps: data.apps || [], appPaths: data.appPaths || {} };
    }
  } catch { /* registry unavailable: standard paths only */ }
  return regCache;
}

function cleanRegPath(p) {
  if (!p || typeof p !== "string") return null;
  let s = p.trim().replace(/^"+|"+$/g, "");
  s = s.replace(/,\s*-?\d+\s*$/, "");
  return s || null;
}

function exeFromRegistry(browser, scan) {
  const ap = scan.appPaths[browser.exeName.toLowerCase()];
  // App Paths is keyed by exe name only; for shared names (chrome.exe is
  // also Chrome Beta/Canary) only accept it for the plain "chrome" entry.
  if (ap && existsSync(ap) && (browser.exeName !== "chrome.exe" || browser.id === "chrome")) return ap;
  let re = null;
  try { re = new RegExp(browser.displayPattern); } catch { /* no pattern */ }
  if (!re) return null;
  for (const app of scan.apps) {
    if (!app.name || !re.test(app.name)) continue;
    const candidates = [];
    const icon = cleanRegPath(app.icon);
    if (icon) {
      if (icon.toLowerCase().endsWith(".exe")) candidates.push(icon);
      candidates.push(join(dirname(icon), browser.exeName));
    }
    const un = cleanRegPath(app.uninst);
    if (un) candidates.push(join(dirname(un), browser.exeName));
    const hit = candidates.find((p) => existsSync(p));
    if (hit) return hit;
  }
  return null;
}

// --- Windows default browser -------------------------------------------
// The controlled browser is whatever the user set as the Windows default
// browser (per-user http/https UserChoice ProgId), as long as it is a
// Chromium-family browser this gateway can drive. Anything else (Firefox,
// an unknown ProgId, a missing exe) falls back to the preference order.
let defaultKindCache;
let defaultProgIdCache;
function defaultBrowserProgId() {
  if (defaultProgIdCache !== undefined) return defaultProgIdCache;
  defaultProgIdCache = null;
  for (const scheme of ["https", "http"]) {
    try {
      const out = execFileSync("reg.exe", ["query", "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\" + scheme + "\\UserChoice", "/v", "ProgId"], { timeout: 5000, windowsHide: true, encoding: "utf8" });
      const m = /ProgId\s+REG_SZ\s+(\S+)/.exec(out);
      if (m) { defaultProgIdCache = m[1]; break; }
    } catch { /* keep looking */ }
  }
  return defaultProgIdCache;
}

function defaultBrowserKind() {
  const progId = defaultBrowserProgId();
  if (!progId) return null;
  const p = progId.toLowerCase();
  const rules = [
    [/^msedge/, "edge"],
    [/^chromehtml/, "chrome"],
    [/^chromebhtml/, "chrome-beta"],
    [/^chromesshtm/, "chrome-canary"],
    [/^brave/, "brave"],
    [/^vivaldi/, "vivaldi"],
    [/^opera/, "opera"],
    [/^qqbrowser/, "qq"],
    [/^360chrome x|^360chromex/, "360x"],
    [/^360/, "360"],
  ];
  for (const [re, id] of rules) if (re.test(p) && BROWSER_BY_ID[id]) return id;
  return null;
}

// Resolve the default browser's exe from its ProgId's open command. This
// finds browsers installed in non-standard locations (e.g. D:\QQBrowser),
// which the standard-path probe below would miss entirely.
function defaultBrowserExe() {
  const progId = defaultBrowserProgId();
  if (!progId) return null;
  try {
    const out = execFileSync("reg.exe", ["query", "HKCR\\" + progId + "\\shell\\open\\command", "/ve"], { timeout: 5000, windowsHide: true, encoding: "utf8" });
    const m = /REG_SZ\s+"([^"]+\.exe)"/i.exec(out) || /REG_SZ\s+(\S+\.exe)/i.exec(out);
    if (m && existsSync(m[1])) return { path: m[1], kind: defaultBrowserKind() || "custom" };
  } catch { /* no open command registered */ }
  return null;
}

// Is the user's everyday browser (not a controlled instance) running?
// Controlled instances always carry --remote-debugging-port in their main
// process command line; everyday instances never do.
async function dailyBrowserRunning(kind) {
  const entry = BROWSER_BY_ID[kind];
  if (!entry) return false;
  const script = "(Get-CimInstance Win32_Process -Filter \"Name='" + entry.exeName + "'\" -ErrorAction SilentlyContinue).CommandLine | Out-String";
  try {
    const r = await runProcess("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], { timeoutMs: 20000, maxBytes: 200000 });
    const mains = (r.stdout || "").split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !x.includes("--type="));
    return mains.some((l) => !l.includes("--remote-debugging-port"));
  } catch { return false; }
}

function findExe() {
  if (process.env.DSH_BROWSER_EXE && existsSync(process.env.DSH_BROWSER_EXE)) {
    return { path: process.env.DSH_BROWSER_EXE, kind: "custom" };
  }
  const defExe = defaultBrowserExe();
  if (defExe) return defExe;
  const def = defaultBrowserKind();
  const kinds = def ? [def, ...BROWSER_ORDER.filter((x) => x !== def)] : BROWSER_ORDER;
  for (const k of kinds) {
    for (const p of BROWSER_BY_ID[k].exePaths) if (p && existsSync(p)) return { path: p, kind: k };
  }
  const scan = registryScan();
  for (const k of kinds) {
    const exe = exeFromRegistry(BROWSER_BY_ID[k], scan);
    if (exe) return { path: exe, kind: k };
  }
  return null;
}

async function closeBrowser() {
  if (state.conn) {
    try { await state.conn.send("Browser.close", {}, undefined, 5000); } catch { /* already gone */ }
  }
  state.conn = null;
  state.proc = null;
  state.pages.clear();
  state.current = null;
  state.namedCtx.clear();
  state.activeCtx = null;
  state.defaultCtxId = null;
  state.elements = [];
  state.contexts.clear();
  state.iframes.clear();
  state.netPending.clear();
  watchedSessions.clear();
  await new Promise((r) => setTimeout(r, 600));
}

async function portFree(port) {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.once("error", () => resolve(false));
    srv.listen(port, "127.0.0.1", () => srv.close(() => resolve(true)));
  });
}

async function fetchJson(url, timeoutMs = 2500) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; } finally { clearTimeout(t); }
}

// Register execution-context and network watchers for one session (a page
// or a cross-origin iframe target). Handlers are idempotent, so the page
// session self-heal re-attaching does not double-count.
const watchedSessions = new Set();
function watchSession(sessionId, targetId, isIframe) {
  const conn = state.conn;
  if (!conn || watchedSessions.has(sessionId)) return;
  watchedSessions.add(sessionId);
  // A target can accumulate several attached sessions over time (the page
  // session self-heal re-attaches); only the current one may record events,
  // or every request and console line shows up once per stale session.
  const isCurrent = () => (isIframe
    ? state.iframes.get(targetId) === sessionId
    : (state.pages.get(targetId) || {}).sessionId === sessionId);
  conn.on(sessionId, "Runtime.executionContextCreated", (params) => {
    const c = params && params.context;
    if (!c) return;
    state.contexts.set(sessionId + "|" + c.id, {
      sessionId,
      contextId: c.id,
      frameId: c.auxData ? c.auxData.frameId : null,
      isDefault: !!(c.auxData && c.auxData.isDefault),
    });
  });
  conn.on(sessionId, "Runtime.executionContextDestroyed", (params) => {
    if (params) state.contexts.delete(sessionId + "|" + params.executionContextId);
  });
  conn.on(sessionId, "Runtime.executionContextsCleared", () => {
    for (const k of [...state.contexts.keys()]) if (k.startsWith(sessionId + "|")) state.contexts.delete(k);
  });
  conn.on(sessionId, "Network.requestWillBeSent", (params) => {
    if (!isCurrent() || !params || !params.request) return;
    if (params.redirectResponse) {
      // A redirect hop reuses the requestId: fold it into the existing
      // entry instead of opening a second one that never finishes.
      const [, ex] = findPending(params.requestId);
      if (ex) { ex.url = params.request.url; ex.status = params.redirectResponse.status; ex.mime = params.redirectResponse.mimeType || ex.mime; return; }
    }
    const key = sessionId + "|" + params.requestId;
    if (state.netPending.has(key)) return;
    const entry = { method: params.request.method, url: params.request.url, type: params.type || "", status: null, mime: "", startedAt: Date.now(), durationMs: null, failed: false };
    state.netPending.set(key, entry);
    state.netLog.push(entry);
    if (state.netLog.length > 300) state.netLog.splice(0, state.netLog.length - 300);
  });
  const findPending = (requestId) => {
    for (const [k, e] of state.netPending.entries()) if (k.endsWith("|" + requestId)) return [k, e];
    return [null, null];
  };
  conn.on(sessionId, "Network.responseReceived", (params) => {
    const [, e] = findPending(params && params.requestId);
    if (e && params.response) { e.status = params.response.status; e.mime = params.response.mimeType || ""; }
  });
  conn.on(sessionId, "Network.loadingFinished", (params) => {
    const [key, e] = findPending(params && params.requestId);
    if (e) { e.durationMs = Date.now() - e.startedAt; state.netPending.delete(key); }
  });
  conn.on(sessionId, "Network.loadingFailed", (params) => {
    const [key, e] = findPending(params && params.requestId);
    if (e) { e.failed = true; e.durationMs = Date.now() - e.startedAt; state.netPending.delete(key); }
  });
}

const attachingIframes = new Set();
async function attachIframe(targetId) {
  const conn = state.conn;
  if (!conn || state.iframes.has(targetId) || attachingIframes.has(targetId)) return;
  attachingIframes.add(targetId);
  try {
  const { sessionId } = await conn.send("Target.attachToTarget", { targetId, flatten: true });
    state.iframes.set(targetId, sessionId);
    watchSession(sessionId, targetId, true);
    await conn.send("Runtime.enable", {}, sessionId).catch(() => {});
    await conn.send("Network.enable", {}, sessionId).catch(() => {});
  } finally { attachingIframes.delete(targetId); }
}

async function attachPage(targetId) {
  const conn = state.conn;
  const { sessionId } = await conn.send("Target.attachToTarget", { targetId, flatten: true });
  // Watchers must be registered before Runtime.enable: enabling Runtime
  // immediately announces the existing execution contexts, and a handler
  // registered afterwards never sees them.
  watchSession(sessionId, targetId, false);
  await conn.send("Page.enable", {}, sessionId).catch(() => {});
  await conn.send("Runtime.enable", {}, sessionId).catch(() => {});
  await conn.send("DOM.enable", {}, sessionId).catch(() => {});
  await conn.send("Network.enable", {}, sessionId).catch(() => {});
  if (state.emulate) applyEmulation(sessionId).catch(() => {});
  const live = new Set([sessionId, ...[...state.pages.values()].map((r) => r.sessionId), ...state.iframes.values()]);
  for (const [k, c] of [...state.contexts.entries()]) if (!live.has(c.sessionId)) state.contexts.delete(k);
  conn.on(sessionId, "Page.frameNavigated", (p) => {
    if ((state.pages.get(targetId) || {}).sessionId !== sessionId) return;
    if (p && p.frame && !p.frame.parentId) {
      state.elements = [];
      // Finalize in-flight entries instead of dropping them unmatched:
      // their finish events can no longer be paired after a navigation,
      // which used to leave Document requests with durationMs null.
      for (const e of state.netPending.values()) if (e.durationMs == null) e.durationMs = Date.now() - e.startedAt;
      state.netPending.clear();
    }
  });
  conn.on(sessionId, "Runtime.consoleAPICalled", (p) => {
    if ((state.pages.get(targetId) || {}).sessionId !== sessionId) return;
    const text = (p.args || []).map((a) => a.value !== undefined ? String(a.value) : (a.description || a.type)).join(" ").slice(0, 300);
    state.consoleLog.push({ type: p.type, text });
    if (state.consoleLog.length > 30) state.consoleLog.shift();
  });
  conn.on(sessionId, "Runtime.exceptionThrown", (p) => {
    if ((state.pages.get(targetId) || {}).sessionId !== sessionId) return;
    const d = p.exceptionDetails || {};
    state.consoleLog.push({ type: "exception", text: String(d.text || "exception").slice(0, 300) });
    if (state.consoleLog.length > 30) state.consoleLog.shift();
  });
  conn.on(sessionId, "Page.javascriptDialogOpening", (p) => {
    state.lastDialog = (p && p.message) || "";
    conn.send("Page.handleJavaScriptDialog", { accept: true }, sessionId).catch(() => {});
  });
  return sessionId;
}

function pageCtx(rec) { return rec.ctx || state.defaultCtxId; }
function inActiveCtx(rec) {
  const active = state.activeCtx || state.defaultCtxId;
  if (!active) return true;
  return pageCtx(rec) === active;
}
function activeCtxName() {
  if (!state.activeCtx) return "default";
  for (const [name, id] of state.namedCtx) if (id === state.activeCtx) return name;
  return "default";
}
function contextList() {
  const counts = new Map();
  for (const r of state.pages.values()) { const c = pageCtx(r); if (c) counts.set(c, (counts.get(c) || 0) + 1); }
  const list = [{ name: "default", active: !state.activeCtx, pages: state.defaultCtxId ? (counts.get(state.defaultCtxId) || 0) : 0 }];
  for (const [name, id] of state.namedCtx) list.push({ name, active: state.activeCtx === id, pages: counts.get(id) || 0 });
  return list;
}

async function refreshPages() {
  const conn = state.conn;
  if (!conn) return [];
  const { targetInfos } = await conn.send("Target.getTargets");
  const pages = (targetInfos || []).filter((t) => t.type === "page");
  const seen = new Set();
  for (const t of pages) {
    seen.add(t.targetId);
    let rec = state.pages.get(t.targetId);
    if (!rec) {
      const sessionId = await attachPage(t.targetId);
      rec = { targetId: t.targetId, sessionId, url: t.url, title: t.title, ctx: t.browserContextId || null };
      state.pages.set(t.targetId, rec);
    } else {
      rec.url = t.url;
      rec.title = t.title;
      if (t.browserContextId) rec.ctx = t.browserContextId;
    }
    if (!state.defaultCtxId && rec.ctx) state.defaultCtxId = rec.ctx;
  }
  for (const t of targetInfos || []) if (t.type === "iframe") attachIframe(t.targetId).catch(() => {});
  for (const id of [...state.pages.keys()]) if (!seen.has(id)) state.pages.delete(id);
  if (!state.current || !state.pages.has(state.current) || !inActiveCtx(state.pages.get(state.current))) {
    const first = [...state.pages.values()].find(inActiveCtx);
    state.current = first ? first.targetId : null;
  }
  return [...state.pages.values()];
}

async function connectTo(port) {
  watchedSessions.clear();
  const version = await fetchJson(`http://127.0.0.1:${port}/json/version`);
  if (!version || !version.webSocketDebuggerUrl) throw new Error("no debugger endpoint on port " + port);
  const conn = new Cdp(version.webSocketDebuggerUrl);
  await conn.connect();
  state.conn = conn;
  state.port = port;
  await conn.send("Target.setDiscoverTargets", { discover: true }).catch(() => {});
  conn.on("", "Target.targetCreated", (params) => {
    const t = params && params.targetInfo;
    if (t && t.type === "iframe") attachIframe(t.targetId).catch(() => {});
  });
  conn.on("", "Target.targetDestroyed", (params) => {
    const sid = state.iframes.get(params && params.targetId);
    if (sid) {
      state.iframes.delete(params.targetId);
      for (const k of [...state.contexts.keys()]) if (k.startsWith(sid + "|")) state.contexts.delete(k);
    }
  });
  await conn.send("Browser.setDownloadBehavior", {
    behavior: "allow",
    downloadPath: state.downloadsDir,
    eventsEnabled: true,
  }).catch(() => {});
  await refreshPages();
  return version;
}

async function ensureBrowser(config, { allowFresh = false } = {}) {
  const bs = browserSettings(config);
  state.settings = bs;
  // The running controlled browser is always reused; browser_launch
  // reattaches to it instead of restarting it.
  if (state.conn && state.proc && state.proc.exitCode === null) {
    await refreshPages().catch(() => {});
    return state;
  }
  if (state.conn && !state.proc) {
    // Reattached connection from a previous gateway run; trust it while it answers.
    try { await refreshPages(); return state; } catch { state.conn = null; }
  }
  state.downloadsDir = join(config.stateDir, "browser-downloads");
  mkdirSync(state.downloadsDir, { recursive: true });
  {
    // Reattach to a still-running controlled browser (e.g. the gateway restarted).
    for (const port of PORTS) {
      const v = await fetchJson(`http://127.0.0.1:${port}/json/version`, 1200);
      if (v && v.webSocketDebuggerUrl) {
        try {
          await connectTo(port);
          if (!state.exe) {
            const f = findExe();
            if (f) { state.exe = f.path; state.browserKind = f.kind; }
          }
          return state;
        } catch { /* keep looking */ }
      }
    }
  }
  const found = findExe();
  if (!found) throw new Error("No supported Chromium browser was found on this PC");
  state.exe = found.path;
  state.browserKind = found.kind;
  // Profile: always the gateway's own persistent profile, never the user's.
  // Chromium refuses a debugger on a user-data dir that belongs to the user's
  // everyday browser, and driving that dir at all risks their logins. The
  // controlled instance therefore keeps a separate profile; any option that
  // asked for the user's directory is reported as ignored instead of applied.
  state.profileKind = "gateway";
  state.profileNote = null;
  state.profileDir = join(config.stateDir, "browser-profile");
  // One launch attempt against `profileDir`. Chromium reuses the user-data dir
  // it is given; when that dir is already owned by the daily browser our
  // process either exits or is absorbed by the running instance, and the debug
  // port never appears - the caller treats that as `quiet` and falls back.
  const launch = async (profileDir) => {
    mkdirSync(profileDir, { recursive: true });
    let port = 0;
    for (const p of PORTS) if (await portFree(p)) { port = p; break; }
    if (!port) throw new Error("no free debugging port in " + PORTS.join(", "));
    const args = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-session-crashed-bubble",
      ...(bs.headless ? ["--headless=new", "--window-size=1920,1080"] : ["--start-maximized"]),
      "about:blank",
    ];
    const proc = spawn(found.path, args, { detached: true, stdio: "ignore" });
    proc.unref();
    // Readiness is decided by the debugger answering. Never by the child's exit
    // code: a detached child on Windows reports exitCode 0 before the browser has
    // initialised, and QQ/360 take tens of seconds to open their window. A child
    // that is still alive gets the whole grace period; only a dead one gives up
    // early, and only a nonzero code is treated as a refusal.
    const graceMs = state.browserKind === "qq" || state.browserKind === "360" || state.browserKind === "360x" ? 90000 : 45000;
    const deadline = Date.now() + graceMs;
    let lastErr = null;
    while (Date.now() < deadline) {
      const v = await fetchJson(`http://127.0.0.1:${port}/json/version`, 900);
      if (v && v.webSocketDebuggerUrl) {
        try { await connectTo(port); return { state, proc }; } catch (e) { lastErr = e; }
      }
      const code = proc.exitCode;
      // 21 is Chromium's "remote debugging disallowed for this user-data dir"
      // (default profile + window for some builds, and Chrome in every mode).
      // Any other nonzero code is an ordinary startup failure worth retrying
      // on the gateway profile. A zero/null code while still initialising is
      // not a failure.
      if (code === 21) return { quiet: true, exit: 21, reason: "该浏览器拒绝在这个目录上开启远程调试（exit 21；Chrome 的默认目录一律拒绝）" };
      if (code !== null && code !== 0) return { quiet: true, exit: code, reason: "browser exited during startup (exit " + code + ")" };
      await new Promise((r) => setTimeout(r, 400));
    }
    return { quiet: true, reason: "debugger did not open within " + Math.round(graceMs / 1000) + "s on port " + port + (lastErr ? ": " + lastErr.message : "") };
  };

  const attempt = await launch(state.profileDir);
  if (attempt.state) {
    state.proc = attempt.proc;
    return state;
  }
  // One profile, one attempt: the receipt says why it failed, and the caller
  // can retry after switching the browser instead of spawning more instances.
  throw new Error("browser did not start: " + attempt.reason);
}

function currentPage() {
  const rec = state.current ? state.pages.get(state.current) : null;
  if (!rec) throw new Error("no page is open; call browser_launch first");
  return rec;
}

// Send a page-scoped command. Chromium sometimes retires the first session of
// a freshly launched browser (the initial about:blank target gets a real
// renderer), which surfaces as "Session with given id not found"; re-attach
// once and retry instead of failing the tool call.
async function pageSend(page, method, params = {}, timeoutMs = 30000) {
  try {
    return await state.conn.send(method, params, page.sessionId, timeoutMs);
  } catch (e) {
    const msg = (e && e.message) || "";
    if (!/session/i.test(msg) || !/not found/i.test(msg)) throw e;
    page.sessionId = await attachPage(page.targetId);
    return await state.conn.send(method, params, page.sessionId, timeoutMs);
  }
}

async function evalJs(page, expression, timeoutMs) {
  const res = await pageSend(page, "Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  }, timeoutMs || 30000);
  if (res.exceptionDetails) {
    const d = res.exceptionDetails;
    throw new Error("page JS error: " + (d.exception && d.exception.description ? d.exception.description.split("\n")[0] : d.text));
  }
  return res.result ? res.result.value : undefined;
}

async function evalIn(page, sessionId, contextId, expression, timeoutMs) {
  const params = { expression, awaitPromise: true, returnByValue: true };
  if (contextId != null) params.contextId = contextId;
  const res = await state.conn.send("Runtime.evaluate", params, sessionId || page.sessionId, timeoutMs || 30000);
  if (res.exceptionDetails) {
    const d = res.exceptionDetails;
    throw new Error("page JS error: " + (d.exception && d.exception.description ? d.exception.description.split("\n")[0] : d.text));
  }
  return res.result ? res.result.value : undefined;
}

async function frameTree(page) {
  const res = await pageSend(page, "Page.getFrameTree", {});
  const map = new Map();
  const walk = (node, parentId) => {
    if (!node || !node.frame) return;
    map.set(node.frame.id, { id: node.frame.id, parentId, url: node.frame.url || "" });
    for (const c of node.childFrames || []) walk(c, node.frame.id);
  };
  walk(res.frameTree, null);
  return map;
}

function pruneNetPending() {
  const cutoff = Date.now() - 30000;
  for (const [k, e] of [...state.netPending.entries()]) {
    if (e.startedAt < cutoff) { e.durationMs = Date.now() - e.startedAt; state.netPending.delete(k); }
  }
}

// The page session's frame tree omits cross-origin (OOPIF) frames in some
// Chromium builds; those frames appear as their own targets carrying a
// parentFrameId. Merge both sources into one hierarchy.
async function buildFrames(page) {
  const map = await frameTree(page).catch(() => new Map());
  try {
    const { targetInfos } = await state.conn.send("Target.getTargets");
    for (const t of targetInfos || []) {
      if (t.type === "iframe" && !map.has(t.targetId)) {
        map.set(t.targetId, { id: t.targetId, parentId: t.parentFrameId || null, url: t.url || "" });
      }
    }
  } catch { /* tree only */ }
  return map;
}

// Evaluate in a frame context; when the frame's session was retired by a
// renderer swap (cross-origin navigation), re-attach and retry once.
async function evalFrame(page, ctx, expression) {
  try {
    return await evalIn(page, ctx.sessionId, ctx.contextId, expression);
  } catch (e) {
    const msg = (e && e.message) || "";
    if (!/session/i.test(msg)) throw e;
    for (const [k, c] of [...state.contexts.entries()]) if (c.sessionId === ctx.sessionId) state.contexts.delete(k);
    for (const [tid, sid] of [...state.iframes.entries()]) if (sid === ctx.sessionId) state.iframes.delete(tid);
    watchedSessions.delete(ctx.sessionId);
    await refreshPages().catch(() => {});
    await new Promise((r) => setTimeout(r, 400));
    const fresh = defaultContexts().find((c) => c.frameId === ctx.frameId);
    if (!fresh) throw e;
    return evalIn(page, fresh.sessionId, fresh.contextId, expression);
  }
}

function defaultContexts() {
  return [...state.contexts.values()].filter((c) => c.isDefault && c.frameId);
}

// Map a point given in a subframe's viewport coordinates to main-frame
// viewport coordinates (what Input.dispatchMouseEvent expects): each hop
// asks the parent frame's own JS where its <iframe> element's content box
// sits in the parent's viewport, and adds the point to it.
const IFRAME_ORIGIN_JS = (url) => `(() => {
  const want = ${JSON.stringify(url || "")};
  const els = [...document.querySelectorAll('iframe')];
  let el = els.find((e) => { const src = e.src || ''; return src && want && (src === want || src.replace(/\\/$/, '') === want.replace(/\\/$/, '')); });
  if (!el && els.length === 1) el = els[0];
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.x + el.clientLeft, y: r.y + el.clientTop };
})()`;

async function viewportPoint(page, frames, byFrame, frameId, vp) {
  let pt = { x: vp.x, y: vp.y };
  let cur = frameId;
  let guard = 0;
  while (guard++ < 12) {
    const info = frames.get(cur);
    if (!info || !info.parentId) break;
    const parentCtx = byFrame.get(info.parentId);
    if (!parentCtx) throw new Error("parent frame context unavailable");
    const origin = await evalFrame(page, parentCtx, IFRAME_ORIGIN_JS(info.url));
    if (!origin) throw new Error("iframe element not found in its parent frame");
    pt = { x: pt.x + origin.x, y: pt.y + origin.y };
    cur = info.parentId;
  }
  return { x: Math.round(pt.x), y: Math.round(pt.y) };
}

// Same selector + visibility filter as READ_JS so ordinals line up: returns
// the ordinal-th visible interactive element's center in frame viewport
// coordinates.
const FIND_JS = (ordinal) => `(() => {
  const nodes = document.querySelectorAll('a[href], button, input, select, textarea, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="tab"], [role="menuitem"], [contenteditable="true"], [onclick]');
  const vis = [];
  for (const el of nodes) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'none' || st.opacity === '0') continue;
    vis.push(el);
  }
  const el = vis[${ordinal}];
  if (!el) return null;
  let r = el.getBoundingClientRect();
  if (r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) {
    el.scrollIntoView({ block: 'center' });
    r = el.getBoundingClientRect();
  }
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), tag: el.tagName.toLowerCase() };
})()`;

async function applyEmulation(sessionId) {
  const e = state.emulate;
  if (!e || !state.conn) return;
  if (e.metrics) await state.conn.send("Emulation.setDeviceMetricsOverride", e.metrics, sessionId).catch(() => {});
  if (e.userAgent != null) await state.conn.send("Emulation.setUserAgentOverride", { userAgent: e.userAgent }, sessionId).catch(() => {});
  state.emulateSession = sessionId;
}

async function waitForLoad(page, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await evalJs(page, "document.readyState").catch(() => "complete");
    if (ready === "complete") return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

const READ_JS = `(() => {
  const out = [];
  const nodes = document.querySelectorAll('a[href], button, input, select, textarea, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="tab"], [role="menuitem"], [contenteditable="true"], [onclick]');
  for (const el of nodes) {
    if (out.length >= 120) break;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'none' || st.opacity === '0') continue;
    let name = el.getAttribute('aria-label') || '';
    if (!name) { const lb = el.getAttribute('aria-labelledby'); if (lb) name = lb.split(/\\s+/).map((i) => { const n = document.getElementById(i); return n ? n.innerText : ''; }).join(' '); }
    if (!name && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA')) { const lab = (el.id && document.querySelector('label[for="' + el.id + '"]')) || el.closest('label'); if (lab) name = lab.innerText; }
    if (!name) name = el.innerText || el.value || el.placeholder || el.getAttribute('title') || '';
    name = name.trim().replace(/\\s+/g, ' ').slice(0, 90);
    out.push({
      tag: el.tagName.toLowerCase(),
      type: el.getAttribute('type') || '',
      name,
      value: (typeof el.value === 'string' ? el.value : '').slice(0, 60),
      x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2),
      w: Math.round(r.width), h: Math.round(r.height)
    });
  }
  return {
    url: location.href,
    title: document.title,
    text: (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').slice(0, 6000),
    elements: out
  };
})()`;

async function resolvePoint(page, { ref, selector, text }) {
  if (ref) {
    const el = state.elements.find((e) => e.ref === ref);
    if (!el) throw new Error("unknown element ref " + ref + "; run browser_read again (refs reset on navigation)");
    if (!el.frameId || el.isMain) return { x: el.x, y: el.y, tag: el.tag };
    // Subframe element: re-locate it inside its own frame, then map the
    // point into main-frame viewport coordinates for the mouse events.
    const tree = await buildFrames(page);
    const byFrame = new Map(defaultContexts().map((c) => [c.frameId, c]));
    const ctx = byFrame.get(el.frameId) || el;
    const loc = await evalFrame(page, ctx, FIND_JS(el.ordinal));
    if (!loc) throw new Error("element " + ref + " is gone; run browser_read again");
    const pt = await viewportPoint(page, tree, byFrame, el.frameId, { x: loc.x, y: loc.y });
    return {
      x: pt.x, y: pt.y, tag: loc.tag,
      isSelect: loc.tag === "select",
      isInput: loc.tag === "input" || loc.tag === "textarea",
      frame: { sessionId: ctx.sessionId, contextId: ctx.contextId, ordinal: el.ordinal },
    };
  }
  const expr = selector
    ? `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), tag: el.tagName.toLowerCase(), isSelect: el.tagName === 'SELECT', isInput: el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' }; })()`
    : `(() => { const want = ${JSON.stringify(text || "")}; const nodes = document.querySelectorAll('a[href], button, input, select, textarea, [role="button"], [role="link"]'); for (const el of nodes) { const label = (el.getAttribute('aria-label') || el.innerText || el.value || '').trim(); if (label && label.includes(want)) { el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), tag: el.tagName.toLowerCase(), isSelect: el.tagName === 'SELECT', isInput: el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' }; } } return null; })()`;
  const pt = await evalJs(page, expr);
  if (!pt) throw new Error("element not found: " + (selector || text));
  return pt;
}

async function clickPoint(page, x, y, button = "left", clickCount = 1) {
  await pageSend(page, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await pageSend(page, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, clickCount });
  await pageSend(page, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, clickCount });
}

const KEYMAP = {
  enter: { key: "Enter", code: "Enter" },
  tab: { key: "Tab", code: "Tab" },
  escape: { key: "Escape", code: "Escape" },
  esc: { key: "Escape", code: "Escape" },
  backspace: { key: "Backspace", code: "Backspace" },
  delete: { key: "Delete", code: "Delete" },
  space: { key: " ", code: "Space" },
  arrowup: { key: "ArrowUp", code: "ArrowUp" },
  arrowdown: { key: "ArrowDown", code: "ArrowDown" },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft" },
  arrowright: { key: "ArrowRight", code: "ArrowRight" },
  home: { key: "Home", code: "Home" },
  end: { key: "End", code: "End" },
  pageup: { key: "PageUp", code: "PageUp" },
  pagedown: { key: "PageDown", code: "PageDown" },
};

async function dispatchKeys(page, combo) {
  const parts = String(combo).split("+").map((s) => s.trim()).filter(Boolean);
  let modifiers = 0;
  const keys = [];
  for (const p of parts) {
    const low = p.toLowerCase();
    if (low === "ctrl" || low === "control") modifiers |= 2;
    else if (low === "alt") modifiers |= 1;
    else if (low === "shift") modifiers |= 8;
    else if (low === "meta" || low === "win" || low === "command") modifiers |= 4;
    else keys.push(p);
  }
  if (!keys.length) throw new Error("no key in combo: " + combo);
  for (const k of keys) {
    const named = KEYMAP[k.toLowerCase()];
    const spec = named || (k.length === 1
      ? { key: k, code: /[a-zA-Z]/.test(k) ? "Key" + k.toUpperCase() : (/[0-9]/.test(k) ? "Digit" + k : "") }
      : { key: k, code: k });
    await pageSend(page, "Input.dispatchKeyEvent", { type: "keyDown", key: spec.key, code: spec.code, modifiers });
    await pageSend(page, "Input.dispatchKeyEvent", { type: "keyUp", key: spec.key, code: spec.code, modifiers });
  }
}

export function registerBrowserTools(registerTool, config, { text, failure }) {
  const wrap = (fn) => async (args) => { try { return await fn(args || {}); } catch (e) { return failure(e); } };

  registerTool(
    "browser_launch",
    {
      title: "Launch the controlled browser",
      annotations: { title: "Launch the controlled browser", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description: "Open a page in the user's default Chromium browser. If that browser is already running as the user's everyday browser, the URL opens as a new tab in its existing window (with the user's logins; the result says openedIn=daily-browser and controlled=false, and the other browser tools cannot see that tab). Otherwise launch (or reattach to) the gateway's controlled instance with its own persistent profile in the gateway state dir. Optionally navigate to a URL. Pass context (a name) to work in an isolated browser context in the controlled instance; omit context for the default context. Starts a browser process.",
      inputSchema: { url: z.string().optional().describe("Optional URL to open after launch"), context: z.string().optional().describe("Isolated context name to create or switch to; omit for the default context") },
    },
    wrap(async ({ url, context }) => {
      const target0 = url ? (/^(https?|file):\/\//i.test(url) ? url : "https://" + url) : null;
      // If the user's everyday browser is already running, open the page as
      // a new tab in that window instead of starting a separate controlled
      // instance: the tab carries the user's logins, but no CDP control.
      if (!context && !browserSettings(config).headless) {
        const found0 = findExe();
        if (found0 && BROWSER_BY_ID[found0.kind] && (await dailyBrowserRunning(found0.kind))) {
          const tabUrl = target0 || "about:blank";
          const p0 = spawn(found0.path, [tabUrl], { detached: true, stdio: "ignore" });
          p0.unref();
          await new Promise((r) => setTimeout(r, 1000));
          return text({
            running: true,
            openedIn: "daily-browser",
            controlled: false,
            browser: found0.kind,
            exe: found0.path,
            url: tabUrl,
            note: "目标浏览器已经在运行，已在它现有的窗口里新建标签页，带你的登录状态。这个标签页不在受控浏览器里，browser_read / browser_click / browser_fill 等工具无法读取或操控它；需要全程操控页面时，请先完全关闭该浏览器，再调用 browser_launch 以受控实例打开。",
          });
        }
      }
      await ensureBrowser(config, { allowFresh: true });
      const target = url ? (/^(https?|file):\/\//i.test(url) ? url : "https://" + url) : null;
      if (typeof context === "string" && context.trim()) {
        const name = context.trim();
        let ctxId = state.namedCtx.get(name);
        if (!ctxId) {
          const created = await state.conn.send("Target.createBrowserContext", { disposeOnDetach: false });
          ctxId = created.browserContextId;
          state.namedCtx.set(name, ctxId);
        }
        state.activeCtx = ctxId;
        let pages = await refreshPages();
        if (!pages.some(inActiveCtx)) {
          const made = await state.conn.send("Target.createTarget", { url: target || "about:blank", browserContextId: ctxId });
          state.current = made.targetId;
          pages = await refreshPages();
          if (target) { const page = currentPage(); await waitForLoad(page).catch(() => {}); }
        } else if (target) {
          const page = currentPage();
          await pageSend(page, "Page.navigate", { url: target });
          await waitForLoad(page).catch(() => {});
        }
        await refreshPages();
      } else {
        if (context !== undefined) state.activeCtx = null;
        await refreshPages();
        if (target) {
          const page = currentPage();
          await pageSend(page, "Page.navigate", { url: target });
          await waitForLoad(page).catch(() => {});
          await refreshPages();
        }
      }
      const pages = await refreshPages();
      const cur = state.pages.get(state.current);
      return text({
        running: true,
        mode: {
          browser: state.browserKind || null,
          headless: !!(state.settings && state.settings.headless),
          profile: state.profileKind || "gateway",
          profileNote: state.profileNote || undefined,
        },
        browser: state.exe,
        port: state.port,
        profileDir: state.profileDir,
        downloadsDir: state.downloadsDir,
        context: activeCtxName(),
        contexts: contextList(),
        pages: pages.filter(inActiveCtx).length,
        current: cur ? { url: cur.url, title: cur.title } : null,
      });
    }),
  );

  registerTool(
    "browser_pages",
    {
      title: "List / open / switch browser pages",
      annotations: { title: "List / open / switch browser pages", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      description: "List the controlled browser's pages (tabs) in the active context, plus the context list. Pass newUrl to open a new page, switchTo (a page number from the list) to make one current, or close (a page number) to close one. Pass context to switch the active context ('default' or a name created by browser_launch), or closeContext to dispose of a named context and its pages. Destructive: closing a page or context discards its state. Starts the controlled Chromium browser (a separate process with the gateway's own profile) first if it is not running.",
      inputSchema: {
        newUrl: z.string().optional(),
        switchTo: z.number().int().optional(),
        close: z.number().int().optional(),
        context: z.string().optional(),
        closeContext: z.string().optional(),
      },
    },
    wrap(async ({ newUrl, switchTo, close, context, closeContext }) => {
      await ensureBrowser(config);
      let pages = await refreshPages();
      if (closeContext) {
        const id = state.namedCtx.get(closeContext);
        if (!id) throw new Error("unknown context: " + closeContext);
        if (state.activeCtx === id) state.activeCtx = null;
        state.namedCtx.delete(closeContext);
        await state.conn.send("Target.disposeBrowserContext", { browserContextId: id }).catch(() => {});
        pages = await refreshPages();
      }
      if (context !== undefined) {
        if (!context || context === "default") state.activeCtx = null;
        else {
          const id = state.namedCtx.get(context);
          if (!id) throw new Error("unknown context: " + context + " (create it with browser_launch)");
          state.activeCtx = id;
        }
        pages = await refreshPages();
      }
      if (newUrl) {
        const target = /^(https?|file):\/\//i.test(newUrl) ? newUrl : "https://" + newUrl;
        const params = { url: target };
        if (state.activeCtx) params.browserContextId = state.activeCtx;
        const { targetId } = await state.conn.send("Target.createTarget", params);
        state.current = targetId;
        pages = await refreshPages();
        const page = state.pages.get(targetId);
        if (page) await waitForLoad(page).catch(() => {});
        pages = await refreshPages();
      }
      if (typeof close === "number") {
        const rec = pages.filter(inActiveCtx)[close - 1];
        if (!rec) throw new Error("no page number " + close);
        await state.conn.send("Target.closeTarget", { targetId: rec.targetId });
        if (state.current === rec.targetId) state.current = null;
        pages = await refreshPages();
      }
      if (typeof switchTo === "number") {
        const rec = pages.filter(inActiveCtx)[switchTo - 1];
        if (!rec) throw new Error("no page number " + switchTo);
        state.current = rec.targetId;
        await state.conn.send("Target.activateTarget", { targetId: rec.targetId }).catch(() => {});
      }
      pages = await refreshPages();
      return text({
        context: activeCtxName(),
        contexts: contextList(),
        pages: pages.filter(inActiveCtx).map((p, i) => ({
          n: i + 1,
          current: p.targetId === state.current,
          url: p.url,
          title: p.title,
        })),
      });
    }),
  );

  registerTool(
    "browser_navigate",
    {
      title: "Navigate the current page",
      annotations: { title: "Navigate the current page", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description: "Go to a URL, or move through history: action url (default), back, forward or reload. Starts the controlled Chromium browser (a separate process with the gateway's own profile) first if it is not running.",
      inputSchema: {
        url: z.string().optional(),
        action: z.enum(["url", "back", "forward", "reload"]).optional(),
      },
    },
    wrap(async ({ url, action }) => {
      await ensureBrowser(config);
      const page = currentPage();
      const act = action || "url";
      if (act === "url") {
        if (!url) throw new Error("url is required for action=url");
        const target = /^https?:\/\//i.test(url) || url.startsWith("data:") || url.startsWith("about:") || url.startsWith("file:") ? url : "https://" + url;
        const res = await pageSend(page, "Page.navigate", { url: target });
        if (res.errorText) throw new Error("navigation failed: " + res.errorText);
      } else if (act === "reload") {
        await pageSend(page, "Page.reload", {});
      } else {
        const hist = await pageSend(page, "Page.getNavigationHistory", {});
        const idx = hist.currentIndex + (act === "back" ? -1 : 1);
        const entry = (hist.entries || [])[idx];
        if (!entry) throw new Error("no history entry to go " + act);
        await pageSend(page, "Page.navigateToHistoryEntry", { entryId: entry.id });
      }
      await waitForLoad(page).catch(() => {});
      await refreshPages();
      const cur = currentPage();
      return text({ url: cur.url, title: cur.title });
    }),
  );

  registerTool(
    "browser_read",
    {
      title: "Read the current page",
      annotations: { title: "Read the current page", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      description: "Read the current page the way an agent should: visible text plus the interactive elements (links, buttons, inputs, selects) with refs like e1, e2 that browser_click and browser_fill accept. Elements inside iframes are included too (marked with a frame field) and their refs work across frames. Refs reset on navigation, so read again after moving. Recent page console errors are included when present. Starts the controlled Chromium browser (a separate process with the gateway's own profile) first if it is not running.",
      inputSchema: {},
    },
    wrap(async () => {
      await ensureBrowser(config);
      const page = currentPage();
      const tree = await buildFrames(page);
      const rootEntry = [...tree.values()].find((f) => !f.parentId);
      const rootId = rootEntry ? rootEntry.id : null;
      const collectContexts = () => {
        const liveSessions = new Set([page.sessionId, ...[...state.pages.values()].map((r) => r.sessionId), ...state.iframes.values()]);
        const liveCtxs = defaultContexts().filter((c) => liveSessions.has(c.sessionId));
        const ctxs = liveCtxs.length ? liveCtxs : defaultContexts();
        const map = new Map();
        for (const c of [...ctxs].sort((a, b) => (b.sessionId === page.sessionId ? 1 : 0) - (a.sessionId === page.sessionId ? 1 : 0))) {
          if (!map.has(c.frameId)) map.set(c.frameId, c);
        }
        return map;
      };
      let byFrame = collectContexts();
      // Iframe targets attach asynchronously (slow on a cold browser). If
      // the document has iframes the frame tree or context map does not know
      // about yet, wait and re-collect a few times before concluding the
      // page has no readable frames.
      let treeNow = tree;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const childFrames = [...treeNow.values()].filter((f) => f.parentId);
        const missingCtx = childFrames.some((f) => !byFrame.has(f.id));
        let missingTree = false;
        if (!childFrames.length) {
          const n = await evalJs(page, "document.querySelectorAll('iframe').length").catch(() => 0);
          missingTree = n > 0;
        }
        if (!missingCtx && !missingTree) break;
        if (missingCtx) {
          // A frame whose stored session died in a renderer swap (cross-
          // origin navigation) never announces new contexts: evict the dead
          // session so refreshPages attaches a fresh one.
          for (const f of childFrames) {
            if (byFrame.has(f.id)) continue;
            const sid = state.iframes.get(f.id);
            if (sid) {
              state.iframes.delete(f.id);
              watchedSessions.delete(sid);
              for (const [k, c] of [...state.contexts.entries()]) if (c.sessionId === sid) state.contexts.delete(k);
            }
          }
        }
        await new Promise((r) => setTimeout(r, 800));
        await refreshPages().catch(() => {});
        treeNow = await buildFrames(page).catch(() => treeNow);
        byFrame = collectContexts();
      }
      const ordered = [];
      if (rootId && byFrame.has(rootId)) ordered.push(byFrame.get(rootId));
      for (const c of byFrame.values()) if (c.frameId !== rootId) ordered.push(c);
      const all = [];
      const texts = [];
      let mainData = null;
      if (!ordered.length) {
        mainData = await evalJs(page, READ_JS);
        (mainData.elements || []).forEach((el, i) => all.push({ ...el, ordinal: i, isMain: true }));
        texts.push(mainData.text);
      }
      for (const ctx of ordered) {
        let data = null;
        try { data = await evalFrame(page, ctx, READ_JS); } catch { data = null; }
        if (!data) continue;
        const isMain = ctx.frameId === rootId;
        const frameUrl = data.url || (tree.get(ctx.frameId) || {}).url || "";
        if (isMain) { mainData = data; texts.push(data.text); }
        else texts.push("\n--- frame: " + frameUrl + " ---\n" + data.text);
        (data.elements || []).forEach((el, i) => all.push({
          ...el, ordinal: i, frameId: ctx.frameId, sessionId: ctx.sessionId,
          contextId: ctx.contextId, frameUrl, isMain,
        }));
      }
      state.elements = all.map((el, i) => ({ ...el, ref: "e" + (i + 1) }));
      const out = {
        url: mainData ? mainData.url : page.url,
        title: mainData ? mainData.title : page.title,
        elements: [],
        text: texts.join("\n").slice(0, 9000),
      };
      for (const el of state.elements) {
        let at = [el.x, el.y];
        if (el.frameId && !el.isMain) {
          try {
            const pt = await viewportPoint(page, treeNow, byFrame, el.frameId, { x: el.x, y: el.y });
            at = [pt.x, pt.y];
          } catch { /* keep frame-local coordinates */ }
        }
        out.elements.push({
          ref: el.ref, tag: el.tag, type: el.type || undefined, name: el.name,
          value: el.value || undefined, at,
          frame: el.isMain ? undefined : el.frameUrl,
        });
      }
      if (state.consoleLog.length) out.console = state.consoleLog.slice(-8);
      if (state.lastDialog) { out.lastDialogAutoAccepted = state.lastDialog; state.lastDialog = null; }
      return text(out);
    }),
  );

  registerTool(
    "browser_click",
    {
      title: "Click an element",
      annotations: { title: "Click an element", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      description: "Click an element on the current page, addressed by ref (from browser_read), by CSS selector, or by visible text. Uses real mouse events at the element's center. button picks left (default), right or middle; clicks=2 double-clicks. Elements inside iframes work through refs. Destructive: a click can submit forms or trigger actions on the site. Starts the controlled Chromium browser (a separate process with the gateway's own profile) first if it is not running.",
      inputSchema: {
        ref: z.string().optional(),
        selector: z.string().optional(),
        text: z.string().optional(),
        button: z.enum(["left", "right", "middle"]).optional(),
        clicks: z.number().int().min(1).max(2).optional(),
      },
    },
    wrap(async ({ ref, selector, text: label, button, clicks }) => {
      await ensureBrowser(config);
      const page = currentPage();
      if (!ref && !selector && !label) throw new Error("pass ref, selector or text");
      const pt = await resolvePoint(page, { ref, selector, text: label });
      await clickPoint(page, pt.x, pt.y, button || "left", clicks || 1);
      await new Promise((r) => setTimeout(r, 400));
      await refreshPages().catch(() => {});
      const cur = currentPage();
      return text({ clicked: { x: pt.x, y: pt.y }, url: cur.url, title: cur.title });
    }),
  );

  registerTool(
    "browser_fill",
    {
      title: "Fill a form field",
      annotations: { title: "Fill a form field", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      description: "Fill an input, textarea or select on the current page, addressed by ref (from browser_read), CSS selector or visible label text. Types like a user (focus, select existing text, insert), so page frameworks see real input events. Set submit=true to press Enter afterwards. Destructive: replaces the field's current value; submit=true submits the form. Starts the controlled Chromium browser (a separate process with the gateway's own profile) first if it is not running.",
      inputSchema: {
        ref: z.string().optional(),
        selector: z.string().optional(),
        text: z.string().optional().describe("Visible label / placeholder text of the field"),
        value: z.string(),
        submit: z.boolean().optional(),
      },
    },
    wrap(async ({ ref, selector, text: label, value, submit }) => {
      await ensureBrowser(config);
      const page = currentPage();
      const pt = await resolvePoint(page, { ref, selector, text: label });
      if (pt.frame) {
        const fillFrame = `(() => {
          const nodes = document.querySelectorAll('a[href], button, input, select, textarea, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="tab"], [role="menuitem"], [contenteditable="true"], [onclick]');
          const vis = [];
          for (const el of nodes) {
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) continue;
            const st = getComputedStyle(el);
            if (st.visibility === 'hidden' || st.display === 'none' || st.opacity === '0') continue;
            vis.push(el);
          }
          const el = vis[${pt.frame.ordinal}];
          if (!el) return false;
          const v = ${JSON.stringify(value)};
          el.focus();
          if (el.tagName === 'SELECT') { el.value = v; }
          else if (el.isContentEditable) { document.execCommand('selectAll', false, null); document.execCommand('insertText', false, v); }
          else {
            const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
            if (el.select) el.select();
            setter.call(el, v);
          }
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        })()`;
        const okFill = await evalIn(page, pt.frame.sessionId, pt.frame.contextId, fillFrame);
        if (!okFill) throw new Error("frame element could not be filled; run browser_read again");
        if (submit) await dispatchKeys(page, "Enter");
        return text({ filled: true, value: value.slice(0, 80) });
      }
      if (pt.isSelect || pt.tag === "select") {
        const sel = selector || null;
        const expr = sel
          ? `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`
          : `(() => { const el = document.elementFromPoint(${pt.x}, ${pt.y}); if (!el) return false; el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`;
        const ok = await evalJs(page, expr);
        if (!ok) throw new Error("select element could not be set");
      } else {
        await clickPoint(page, pt.x, pt.y);
        await dispatchKeys(page, "ctrl+a");
        await pageSend(page, "Input.insertText", { text: value });
      }
      if (submit) await dispatchKeys(page, "Enter");
      return text({ filled: true, value: value.slice(0, 80) });
    }),
  );

  registerTool(
    "browser_keys",
    {
      title: "Send keys to the page",
      annotations: { title: "Send keys to the page", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      description: "Send a key or shortcut to the current page, e.g. Enter, Tab, Escape, ctrl+l, ctrl+a, ctrl+shift+t, ArrowDown. Separate multiple keys with spaces in one call to send them in sequence. Destructive: keys can submit forms or trigger actions on the site. Starts the controlled Chromium browser (a separate process with the gateway's own profile) first if it is not running.",
      inputSchema: { keys: z.string() },
    },
    wrap(async ({ keys }) => {
      await ensureBrowser(config);
      const page = currentPage();
      for (const combo of String(keys).split(/\s+/).filter(Boolean)) await dispatchKeys(page, combo);
      return text({ sent: keys });
    }),
  );

  registerTool(
    "browser_eval",
    {
      title: "Run JavaScript in the page",
      annotations: { title: "Run JavaScript in the page", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      description: "Evaluate JavaScript in the current page and return the value (promises are awaited). The escape hatch for anything the other browser tools do not cover: reading DOM data, calling page functions, extracting structured content. Destructive: the script can change the page or act on the site with the browser's session. Starts the controlled Chromium browser (a separate process with the gateway's own profile) first if it is not running.",
      inputSchema: { expression: z.string() },
    },
    wrap(async ({ expression }) => {
      await ensureBrowser(config);
      const page = currentPage();
      const value = await evalJs(page, expression, 60000);
      let out;
      try { out = typeof value === "string" ? value : JSON.stringify(value, null, 2); }
      catch { out = String(value); }
      if (out && out.length > 8000) out = out.slice(0, 8000) + "\n... (truncated)";
      return text(out === undefined ? "(undefined)" : out);
    }),
  );

  registerTool(
    "browser_screenshot",
    {
      title: "Screenshot the current page",
      annotations: { title: "Screenshot the current page", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      description: "Capture the controlled browser's current page as an image (the page itself, not the desktop). Prefer browser_read when you only need text; screenshot when visual layout matters. fullPage=true captures the whole scrollable page and can be very large — use it sparingly. Defaults to jpeg to save tokens. Starts the controlled Chromium browser (a separate process with the gateway's own profile) first if it is not running.",
      inputSchema: {
        fullPage: z.boolean().optional(),
        format: z.enum(["png", "jpeg"]).optional().describe("Image format (default jpeg; png only when pixel-exact)"),
        quality: z.number().int().min(1).max(100).optional().describe("JPEG quality (default 80)"),
      },
    },
    wrap(async ({ fullPage, format, quality }) => {
      await ensureBrowser(config);
      const page = currentPage();
      const fmt = format === "png" ? "png" : "jpeg";
      const params = { format: fmt };
      if (fmt === "jpeg") params.quality = quality ?? 80;
      if (fullPage) params.captureBeyondViewport = true;
      const res = await pageSend(page, "Page.captureScreenshot", params, 60000);
      return {
        content: [
          { type: "text", text: "Browser page: " + (page.title || page.url) },
          { type: "image", data: res.data, mimeType: "image/" + fmt },
        ],
      };
    }),
  );

  registerTool(
    "browser_wait",
    {
      title: "Wait for a page condition",
      annotations: { title: "Wait for a page condition", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      description: "Wait until a condition holds on the current page: a CSS selector appears, visible text appears, the URL contains a string, or the page finishes loading. Polls until timeoutMs (default 10000, max 60000). Starts the controlled Chromium browser (a separate process with the gateway's own profile) first if it is not running.",
      inputSchema: {
        selector: z.string().optional(),
        text: z.string().optional(),
        urlContains: z.string().optional(),
        load: z.boolean().optional(),
        networkIdle: z.boolean().optional().describe("Wait until no network requests are in flight for 600 ms"),
        timeoutMs: z.number().int().optional(),
      },
    },
    wrap(async ({ selector, text: label, urlContains, load, networkIdle, timeoutMs }) => {
      await ensureBrowser(config);
      const page = currentPage();
      const limit = Math.min(Math.max(timeoutMs || 10000, 500), 60000);
      const deadline = Date.now() + limit;
      let lastUrl = page.url;
      let idleSince = 0;
      while (Date.now() < deadline) {
        let ok = false;
        if (networkIdle) {
          pruneNetPending();
          if (state.netPending.size === 0) { if (!idleSince) idleSince = Date.now(); ok = Date.now() - idleSince >= 600; }
          else { idleSince = 0; ok = false; }
        }
        else if (selector) ok = !!(await evalJs(page, `!!document.querySelector(${JSON.stringify(selector)})`).catch(() => false));
        else if (label) ok = !!(await evalJs(page, `(document.body && document.body.innerText || '').includes(${JSON.stringify(label)})`).catch(() => false));
        else if (urlContains) { await refreshPages().catch(() => {}); lastUrl = currentPage().url; ok = (lastUrl || "").includes(urlContains); }
        else ok = (await evalJs(page, "document.readyState").catch(() => "complete")) === "complete";
        if (ok) return text({ satisfied: true, waitedMs: limit - (deadline - Date.now()), url: currentPage().url });
        await new Promise((r) => setTimeout(r, 250));
      }
      throw new Error("condition not met within " + limit + " ms");
    }),
  );

  registerTool(
    "browser_hover",
    {
      title: "Hover an element",
      annotations: { title: "Hover an element", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      description: "Move the mouse over an element (by ref, CSS selector or visible text) and leave it there briefly, so hover menus, tooltips and :hover states appear. Follow with browser_read or browser_screenshot to see the result. Starts the controlled Chromium browser (a separate process with the gateway's own profile) first if it is not running.",
      inputSchema: {
        ref: z.string().optional(),
        selector: z.string().optional(),
        text: z.string().optional(),
      },
    },
    wrap(async ({ ref, selector, text: label }) => {
      await ensureBrowser(config);
      const page = currentPage();
      if (!ref && !selector && !label) throw new Error("pass ref, selector or text");
      const pt = await resolvePoint(page, { ref, selector, text: label });
      await pageSend(page, "Input.dispatchMouseEvent", { type: "mouseMoved", x: Math.max(0, pt.x - 24), y: Math.max(0, pt.y - 12) });
      await pageSend(page, "Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y });
      await new Promise((r) => setTimeout(r, 450));
      return text({ hovered: { x: pt.x, y: pt.y }, url: currentPage().url });
    }),
  );

  registerTool(
    "browser_drag",
    {
      title: "Drag between two points on the page",
      annotations: { title: "Drag between two points on the page", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      description: "Press the mouse at a start element (fromRef / fromSelector / fromText), glide to an end element (toRef / toSelector / toText) or to explicit toX/toY page coordinates, and release. Works for sliders, sortable lists and mouse-driven drag widgets; pure HTML5 drag-and-drop targets may not react to synthetic mouse drags. Destructive: a drag can move or reorder data on the site. Starts the controlled Chromium browser (a separate process with the gateway's own profile) first if it is not running.",
      inputSchema: {
        fromRef: z.string().optional(),
        fromSelector: z.string().optional(),
        fromText: z.string().optional(),
        toRef: z.string().optional(),
        toSelector: z.string().optional(),
        toText: z.string().optional(),
        toX: z.number().optional(),
        toY: z.number().optional(),
      },
    },
    wrap(async ({ fromRef, fromSelector, fromText, toRef, toSelector, toText, toX, toY }) => {
      await ensureBrowser(config);
      const page = currentPage();
      const from = await resolvePoint(page, { ref: fromRef, selector: fromSelector, text: fromText });
      let to;
      if (typeof toX === "number" && typeof toY === "number") to = { x: Math.round(toX), y: Math.round(toY) };
      else to = await resolvePoint(page, { ref: toRef, selector: toSelector, text: toText });
      await pageSend(page, "Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x, y: from.y });
      await pageSend(page, "Input.dispatchMouseEvent", { type: "mousePressed", x: from.x, y: from.y, button: "left", clickCount: 1 });
      const steps = 12;
      for (let i = 1; i <= steps; i += 1) {
        const x = Math.round(from.x + ((to.x - from.x) * i) / steps);
        const y = Math.round(from.y + ((to.y - from.y) * i) / steps);
        await pageSend(page, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "left" });
        await new Promise((r) => setTimeout(r, 25));
      }
      await pageSend(page, "Input.dispatchMouseEvent", { type: "mouseReleased", x: to.x, y: to.y, button: "left", clickCount: 1 });
      return text({ dragged: { from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y } } });
    }),
  );

  registerTool(
    "browser_pdf",
    {
      title: "Print the page to a PDF file",
      annotations: { title: "Print the page to a PDF file", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
      description: "Print the current page to a PDF on this PC (Chromium's print-to-PDF). Returns the file path and size. Defaults to the browser downloads folder; pass an absolute path to save elsewhere. Destructive: an existing file at that path is overwritten. Starts the controlled Chromium browser (a separate process with the gateway's own profile) first if it is not running.",
      inputSchema: {
        path: z.string().optional(),
        landscape: z.boolean().optional(),
      },
    },
    wrap(async ({ path, landscape }) => {
      await ensureBrowser(config);
      const page = currentPage();
      const res = await pageSend(page, "Page.printToPDF", { printBackground: true, landscape: !!landscape }, 60000);
      const buf = Buffer.from(res.data, "base64");
      const safe = String(page.title || "page").replace(/[\\/:*?"<>|]+/g, "_").slice(0, 60).trim() || "page";
      const dest = path || join(state.downloadsDir, safe + ".pdf");
      writeFileSync(dest, buf);
      return text({ path: dest, bytes: buf.length });
    }),
  );

  registerTool(
    "browser_network",
    {
      title: "Inspect recent network requests",
      annotations: { title: "Inspect recent network requests", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      description: "List the network requests the controlled browser has made recently (newest last): method, URL, status, MIME type, duration. Useful to debug loading problems or confirm data arrived. Pass filter to match a URL substring, failuresOnly for failed or 4xx/5xx requests. Starts the controlled Chromium browser (a separate process with the gateway's own profile) first if it is not running.",
      inputSchema: {
        limit: z.number().int().optional(),
        filter: z.string().optional(),
        failuresOnly: z.boolean().optional(),
      },
    },
    wrap(async ({ limit, filter, failuresOnly }) => {
      await ensureBrowser(config);
      pruneNetPending();
      let entries = state.netLog.slice();
      if (filter) entries = entries.filter((e) => e.url.includes(filter));
      if (failuresOnly) entries = entries.filter((e) => e.failed || (e.status != null && e.status >= 400));
      const n = Math.min(Math.max(limit || 50, 1), 300);
      entries = entries.slice(-n);
      return text({
        inFlight: state.netPending.size,
        total: state.netLog.length,
        entries: entries.map((e) => ({
          method: e.method,
          url: e.url.length > 220 ? e.url.slice(0, 220) + "…" : e.url,
          type: e.type || undefined,
          status: e.status,
          mime: e.mime || undefined,
          durationMs: e.durationMs,
          failed: e.failed || undefined,
        })),
      });
    }),
  );

  registerTool(
    "browser_cookies",
    {
      title: "Read browser cookies",
      annotations: { title: "Read browser cookies", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      description: "List cookies in the controlled browser's profile: for one URL (its domain) or for the whole profile. Values are hidden unless includeValues=true - only ask for them when you truly need a session value. Starts the controlled Chromium browser (a separate process with the gateway's own profile) first if it is not running.",
      inputSchema: {
        url: z.string().optional(),
        includeValues: z.boolean().optional(),
      },
    },
    wrap(async ({ url, includeValues }) => {
      await ensureBrowser(config);
      const page = currentPage();
      let cookies;
      if (url) {
        const res = await pageSend(page, "Network.getCookies", { urls: [url] });
        cookies = res.cookies || [];
      } else {
        const res = await state.conn.send("Storage.getCookies", {});
        cookies = res.cookies || [];
      }
      return text({
        count: cookies.length,
        cookies: cookies.slice(0, 200).map((c) => ({
          name: c.name,
          domain: c.domain,
          path: c.path,
          expires: c.expires > 0 ? new Date(c.expires * 1000).toISOString() : "session",
          httpOnly: c.httpOnly || undefined,
          secure: c.secure || undefined,
          value: includeValues ? c.value : undefined,
        })),
      });
    }),
  );

  registerTool(
    "browser_emulate",
    {
      title: "Emulate a device / viewport",
      annotations: { title: "Emulate a device / viewport", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      description: "Override the page viewport and user agent: pass width+height (and mobile=true for a phone-like viewport with touch and a 2x scale), and/or a userAgent string. The override also applies to pages opened afterwards. reset=true clears all emulation. Starts the controlled Chromium browser (a separate process with the gateway's own profile) first if it is not running.",
      inputSchema: {
        width: z.number().int().optional(),
        height: z.number().int().optional(),
        mobile: z.boolean().optional(),
        userAgent: z.string().optional(),
        reset: z.boolean().optional(),
      },
    },
    wrap(async ({ width, height, mobile, userAgent, reset }) => {
      await ensureBrowser(config);
      const page = currentPage();
      // Force the session self-heal first: overrides are applied and cleared
      // through raw session sends, which must target the live session.
      await pageSend(page, "Page.getFrameTree", {}).catch(() => {});
      if (reset) {
        state.emulate = null;
        // Overrides stick to the session that set them in some builds, so
        // clear on the applying session as well as the current one.
        const targets = new Set([page.sessionId, state.emulateSession].filter(Boolean));
        for (const sid of targets) {
          await state.conn.send("Emulation.clearDeviceMetricsOverride", {}, sid).catch(() => {});
          await state.conn.send("Emulation.setUserAgentOverride", { userAgent: "" }, sid).catch(() => {});
          await state.conn.send("Emulation.setTouchEmulationEnabled", { enabled: false }, sid).catch(() => {});
        }
        state.emulateSession = null;
        // Some builds keep the cleared override until the next layout, so
        // also set explicit metrics measured from a fresh tab (which reports
        // the natural viewport size), then reload into them.
        try {
          const { targetId: tmpId } = await state.conn.send("Target.createTarget", { url: "about:blank" });
          const { sessionId: tmpSession } = await state.conn.send("Target.attachToTarget", { targetId: tmpId, flatten: true });
          const dims = await state.conn.send("Runtime.evaluate", { expression: "({ w: window.innerWidth, h: window.innerHeight })", returnByValue: true }, tmpSession)
            .then((r) => (r.result ? r.result.value : null)).catch(() => null);
          await state.conn.send("Target.closeTarget", { targetId: tmpId }).catch(() => {});
          if (dims && dims.w) {
            await pageSend(page, "Emulation.setDeviceMetricsOverride", { width: dims.w, height: dims.h, deviceScaleFactor: 1, mobile: false });
          }
        } catch { /* fall through to the reload */ }
        await pageSend(page, "Page.reload", {}).catch(() => {});
        await waitForLoad(page).catch(() => {});
      } else {
        const next = { ...(state.emulate || {}) };
        if (typeof width === "number" && typeof height === "number") {
          next.metrics = { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile: !!mobile };
          if (mobile) await pageSend(page, "Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }).catch(() => {});
        }
        if (typeof userAgent === "string") next.userAgent = userAgent;
        state.emulate = next;
        await applyEmulation(page.sessionId);
      }
      const ua = await evalJs(page, "navigator.userAgent").catch(() => null);
      const iw = await evalJs(page, "window.innerWidth").catch(() => null);
      return text({ emulate: state.emulate, userAgent: ua, innerWidth: iw });
    }),
  );

  registerTool(
    "browser_upload",
    {
      title: "Upload files through a file input",
      annotations: { title: "Upload files through a file input", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      description: "Set files on an <input type=file> identified by CSS selector, using absolute paths on this PC. The change event fires as if the user picked the files. Starts the controlled Chromium browser (a separate process with the gateway's own profile) first if it is not running.",
      inputSchema: {
        selector: z.string(),
        files: z.array(z.string()).min(1),
      },
    },
    wrap(async ({ selector, files }) => {
      await ensureBrowser(config);
      const page = currentPage();
      for (const f of files) if (!existsSync(f)) throw new Error("file not found: " + f);
      const doc = await pageSend(page, "DOM.getDocument", { depth: 1 });
      const found = await pageSend(page, "DOM.querySelector", { nodeId: doc.root.nodeId, selector });
      if (!found.nodeId) throw new Error("no element matches selector: " + selector);
      await pageSend(page, "DOM.setFileInputFiles", { nodeId: found.nodeId, files });
      return text({ uploaded: files });
    }),
  );

  registerTool(
    "browser_downloads",
    {
      title: "Check browser downloads",
      annotations: { title: "Check browser downloads", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      description: "List files in the controlled browser's download folder (newest first). Files ending in .crdownload are still downloading. Pass waitFor (a filename substring) to wait until that download finishes. Starts the controlled Chromium browser (a separate process with the gateway's own profile) first if it is not running.",
      inputSchema: {
        waitFor: z.string().optional(),
        timeoutMs: z.number().int().optional(),
      },
    },
    wrap(async ({ waitFor, timeoutMs }) => {
      await ensureBrowser(config);
      const list = () => {
        if (!existsSync(state.downloadsDir)) return [];
        return readdirSync(state.downloadsDir)
          .map((name) => {
            const p = join(state.downloadsDir, name);
            const st = statSync(p);
            return { name, size: st.size, modifiedAt: st.mtime.toISOString(), downloading: name.endsWith(".crdownload") };
          })
          .sort((a, b) => (a.modifiedAt < b.modifiedAt ? 1 : -1));
      };
      if (waitFor) {
        const limit = Math.min(Math.max(timeoutMs || 30000, 1000), 120000);
        const deadline = Date.now() + limit;
        while (Date.now() < deadline) {
          const hit = list().find((f) => f.name.includes(waitFor) && !f.downloading);
          if (hit) return text({ finished: hit, files: list().slice(0, 10) });
          await new Promise((r) => setTimeout(r, 700));
        }
        throw new Error("download did not finish within " + limit + " ms: " + waitFor);
      }
      return text(list().slice(0, 20));
    }),
  );
}
