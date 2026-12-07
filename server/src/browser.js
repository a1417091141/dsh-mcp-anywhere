// Browser control tools: drive a real Chromium (Edge or Chrome) over CDP.
// The browser runs with a persistent profile inside the gateway state dir,
// so logins survive restarts and the user can take over the visible window
// at any time (sign in once, the agent reuses the session afterwards). It is
// a separate profile from the user's everyday browser on purpose: Chromium
// refuses remote debugging on the default profile, so no tool can drive the
// user's main browser - this one is the agent's own browser.
//
// Zero new dependencies: Node's global WebSocket speaks CDP directly.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { z } from "zod";
import { runProcess } from "./exec.js";

const PF_DIR = process.env.ProgramFiles || "C:\\Program Files";
const PF86_DIR = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
const LA_DIR = process.env.LOCALAPPDATA || "";
const RA_DIR = process.env.APPDATA || "";

// Chromium-family browsers this gateway can drive over CDP, in preference
// order. exePaths are probed in order; userDataDir powers the daily-profile
// clone (null when the layout is not the standard Chromium one). Mirrors
// src/browsers.js on the plugin side; keep the two in step.
const BROWSERS = [
  { id: "edge", exeName: "msedge.exe", exePaths: [join(PF86_DIR, "Microsoft\\Edge\\Application\\msedge.exe"), join(PF_DIR, "Microsoft\\Edge\\Application\\msedge.exe"), join(LA_DIR, "Microsoft\\Edge\\Application\\msedge.exe")], userDataDir: join(LA_DIR, "Microsoft\\Edge\\User Data") },
  { id: "chrome", exeName: "chrome.exe", exePaths: [join(PF_DIR, "Google\\Chrome\\Application\\chrome.exe"), join(PF86_DIR, "Google\\Chrome\\Application\\chrome.exe"), join(LA_DIR, "Google\\Chrome\\Application\\chrome.exe")], userDataDir: join(LA_DIR, "Google\\Chrome\\User Data") },
  { id: "brave", exeName: "brave.exe", exePaths: [join(PF_DIR, "BraveSoftware\\Brave-Browser\\Application\\brave.exe"), join(PF86_DIR, "BraveSoftware\\Brave-Browser\\Application\\brave.exe"), join(LA_DIR, "BraveSoftware\\Brave-Browser\\Application\\brave.exe")], userDataDir: join(LA_DIR, "BraveSoftware\\Brave-Browser\\User Data") },
  { id: "vivaldi", exeName: "vivaldi.exe", exePaths: [join(LA_DIR, "Vivaldi\\Application\\vivaldi.exe"), join(PF_DIR, "Vivaldi\\Application\\vivaldi.exe"), join(PF86_DIR, "Vivaldi\\Application\\vivaldi.exe")], userDataDir: join(LA_DIR, "Vivaldi\\User Data") },
  { id: "opera", exeName: "opera.exe", exePaths: [join(LA_DIR, "Programs\\Opera\\opera.exe"), join(PF_DIR, "Opera\\opera.exe"), join(PF86_DIR, "Opera\\opera.exe")], userDataDir: join(RA_DIR, "Opera Software\\Opera Stable") },
  { id: "opera-gx", exeName: "opera.exe", exePaths: [join(LA_DIR, "Programs\\Opera GX\\opera.exe"), join(PF_DIR, "Opera GX\\opera.exe")], userDataDir: join(RA_DIR, "Opera Software\\Opera GX Stable") },
  { id: "chrome-beta", exeName: "chrome.exe", exePaths: [join(PF_DIR, "Google\\Chrome Beta\\Application\\chrome.exe"), join(PF86_DIR, "Google\\Chrome Beta\\Application\\chrome.exe"), join(LA_DIR, "Google\\Chrome Beta\\Application\\chrome.exe")], userDataDir: join(LA_DIR, "Google\\Chrome Beta\\User Data") },
  { id: "chrome-canary", exeName: "chrome.exe", exePaths: [join(LA_DIR, "Google\\Chrome SxS\\Application\\chrome.exe"), join(PF_DIR, "Google\\Chrome SxS\\Application\\chrome.exe")], userDataDir: join(LA_DIR, "Google\\Chrome SxS\\User Data") },
  { id: "360x", exeName: "360ChromeX.exe", exePaths: [join(LA_DIR, "360ChromeX\\Chrome\\Application\\360ChromeX.exe"), join(PF86_DIR, "360\\360ChromeX\\Chrome\\Application\\360ChromeX.exe")], userDataDir: null },
  { id: "360", exeName: "360chrome.exe", exePaths: [join(LA_DIR, "360Chrome\\Chrome\\Application\\360chrome.exe"), join(PF86_DIR, "360\\360Chrome\\Chrome\\Application\\360chrome.exe")], userDataDir: null },
  { id: "qq", exeName: "QQBrowser.exe", exePaths: [join(PF86_DIR, "Tencent\\QQBrowser\\QQBrowser.exe"), join(PF_DIR, "Tencent\\QQBrowser\\QQBrowser.exe"), join(LA_DIR, "Tencent\\QQBrowser\\QQBrowser.exe"), "D:\\Tencent\\QQBrowser\\QQBrowser.exe"], userDataDir: null },
];
const BROWSER_ORDER = BROWSERS.map((b) => b.id);
const BROWSER_BY_ID = Object.fromEntries(BROWSERS.map((b) => [b.id, b]));

const PORTS = [19333, 19334, 19335, 19336, 19337];

const state = {
  proc: null,
  port: 0,
  exe: null,
  conn: null,
  pages: new Map(), // targetId -> { targetId, sessionId, url, title }
  current: null, // targetId
  elements: [], // last browser_read elements: { ref, x, y, tag }
  consoleLog: [], // { page, type, text }
  lastDialog: null,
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
  return {
    exe: typeof b.exe === "string" && b.exe ? b.exe : "auto",
    headless: !!b.headless,
    fresh: !!b.fresh,
    dailyProfile: !!b.dailyProfile,
  };
}

function findExe(kind) {
  if (process.env.DSH_BROWSER_EXE && existsSync(process.env.DSH_BROWSER_EXE)) {
    return { path: process.env.DSH_BROWSER_EXE, kind: "custom" };
  }
  const kinds = kind && kind !== "auto" && BROWSER_BY_ID[kind] ? [kind] : BROWSER_ORDER;
  for (const k of kinds) {
    for (const p of BROWSER_BY_ID[k].exePaths) if (p && existsSync(p)) return { path: p, kind: k };
  }
  return null;
}

// Is the user's everyday browser (not our controlled instance) running?
// Main processes of controlled instances always carry --remote-debugging-port.
async function dailyBrowserRunning(kind) {
  const entry = BROWSER_BY_ID[kind];
  const exeName = entry ? entry.exeName : "msedge.exe";
  const script = "(Get-CimInstance Win32_Process -Filter \"Name='" + exeName + "'\" -ErrorAction SilentlyContinue).CommandLine | Out-String";
  const r = await runProcess("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], { timeoutMs: 20000, maxBytes: 200000 });
  const mains = (r.stdout || "").split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !x.includes("--type="));
  return mains.some((l) => !l.includes("--remote-debugging-port"));
}

// Copy the daily browser profile (minus caches and lock files) so the
// controlled browser can start from it: cookies stay decryptable because the
// copy includes Local State and runs as the same Windows user.
async function refreshClone(kind, dest) {
  const entry = BROWSER_BY_ID[kind];
  const srcDir = entry && entry.userDataDir;
  if (!srcDir) throw new Error("该浏览器没有标准的 Chromium 配置目录，无法克隆日常配置: " + kind);
  if (!existsSync(srcDir)) throw new Error("daily browser profile not found for " + kind + ": " + srcDir);
  mkdirSync(dest, { recursive: true });
  const args = [srcDir, dest, "/E", "/NFL", "/NDL", "/NJH", "/NJS", "/R:1", "/W:1",
    "/XD", "Cache", "Code Cache", "GPUCache", "DawnCache", "GrShaderCache", "ShaderCache", "blob_storage", "Service Worker",
    "/XF", "lockfile", "SingletonLock", "SingletonCookie", "SingletonSocket", "*.tmp"];
  const r = await runProcess("robocopy.exe", args, { timeoutMs: 300000, maxBytes: 20000 });
  if (r.exitCode !== null && r.exitCode > 7) {
    throw new Error("profile clone failed (robocopy " + r.exitCode + "): " + (r.stderr || "").slice(0, 200));
  }
}

async function closeBrowser() {
  if (state.conn) {
    try { await state.conn.send("Browser.close", {}, undefined, 5000); } catch { /* already gone */ }
  }
  state.conn = null;
  state.proc = null;
  state.pages.clear();
  state.current = null;
  state.elements = [];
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

async function attachPage(targetId) {
  const conn = state.conn;
  const { sessionId } = await conn.send("Target.attachToTarget", { targetId, flatten: true });
  await conn.send("Page.enable", {}, sessionId).catch(() => {});
  await conn.send("Runtime.enable", {}, sessionId).catch(() => {});
  await conn.send("DOM.enable", {}, sessionId).catch(() => {});
  conn.on(sessionId, "Page.frameNavigated", (p) => {
    if (p && p.frame && !p.frame.parentId) state.elements = [];
  });
  conn.on(sessionId, "Runtime.consoleAPICalled", (p) => {
    const text = (p.args || []).map((a) => a.value !== undefined ? String(a.value) : (a.description || a.type)).join(" ").slice(0, 300);
    state.consoleLog.push({ type: p.type, text });
    if (state.consoleLog.length > 30) state.consoleLog.shift();
  });
  conn.on(sessionId, "Runtime.exceptionThrown", (p) => {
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
      rec = { targetId: t.targetId, sessionId, url: t.url, title: t.title };
      state.pages.set(t.targetId, rec);
    } else {
      rec.url = t.url;
      rec.title = t.title;
    }
  }
  for (const id of [...state.pages.keys()]) if (!seen.has(id)) state.pages.delete(id);
  if (!state.current || !state.pages.has(state.current)) {
    const first = state.pages.keys().next();
    state.current = first.done ? null : first.value;
  }
  return [...state.pages.values()];
}

async function connectTo(port) {
  const version = await fetchJson(`http://127.0.0.1:${port}/json/version`);
  if (!version || !version.webSocketDebuggerUrl) throw new Error("no debugger endpoint on port " + port);
  const conn = new Cdp(version.webSocketDebuggerUrl);
  await conn.connect();
  state.conn = conn;
  state.port = port;
  await conn.send("Target.setDiscoverTargets", { discover: true }).catch(() => {});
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
  // Fresh mode restarts the browser on browser_launch only. Other tools
  // must reuse the running browser, or every call would wipe the page.
  if (bs.fresh && allowFresh) {
    // "New browser every time": close whatever controlled browser exists,
    // including an orphan from a previous gateway run, then start clean.
    await closeBrowser();
    for (const port of PORTS) {
      const v = await fetchJson(`http://127.0.0.1:${port}/json/version`, 1000);
      if (v && v.webSocketDebuggerUrl) {
        try {
          const c = new Cdp(v.webSocketDebuggerUrl);
          await c.connect();
          await c.send("Browser.close", {}, undefined, 4000);
        } catch { /* not ours or already gone */ }
      }
    }
    await new Promise((r) => setTimeout(r, 800));
  }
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
  if (!(bs.fresh && allowFresh)) {
    // Reattach to a still-running controlled browser (e.g. the gateway restarted).
    for (const port of PORTS) {
      const v = await fetchJson(`http://127.0.0.1:${port}/json/version`, 1200);
      if (v && v.webSocketDebuggerUrl) {
        try {
          await connectTo(port);
          if (!state.exe) {
            const f = findExe(bs.exe);
            if (f) { state.exe = f.path; state.browserKind = f.kind; }
          }
          return state;
        } catch { /* keep looking */ }
      }
    }
  }
  const found = findExe(bs.exe);
  if (!found) throw new Error("No supported Chromium browser was found on this PC");
  state.exe = found.path;
  state.browserKind = found.kind;
  // Profile: the gateway's own persistent profile, or a clone of the daily one.
  state.profileKind = "gateway";
  state.cloneNote = null;
  state.profileDir = join(config.stateDir, "browser-profile");
  if (bs.dailyProfile) {
    const kind = found.kind === "custom" ? "edge" : found.kind;
    const dest = join(config.stateDir, "browser-profile-daily-" + kind);
    if (!(await dailyBrowserRunning(kind))) {
      await refreshClone(kind, dest);
      state.cloneNote = "refreshed from the daily browser profile";
    } else if (existsSync(join(dest, "Local State"))) {
      state.cloneNote = "daily browser is running; using the last clone";
    } else {
      throw new Error("你的日常浏览器正在运行，且还没有克隆过配置。请先完全关闭日常浏览器，再调用一次 browser_launch 生成克隆。");
    }
    state.profileDir = dest;
    state.profileKind = "daily-clone";
  }
  mkdirSync(state.profileDir, { recursive: true });
  let port = 0;
  for (const p of PORTS) if (await portFree(p)) { port = p; break; }
  if (!port) throw new Error("no free debugging port in " + PORTS.join(", "));
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${state.profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-session-crashed-bubble",
    ...(bs.headless ? ["--headless=new", "--window-size=1920,1080"] : ["--start-maximized"]),
    "about:blank",
  ];
  state.proc = spawn(found.path, args, { detached: true, stdio: "ignore" });
  state.proc.unref();
  const deadline = Date.now() + 20000;
  let lastErr = null;
  while (Date.now() < deadline) {
    try { await connectTo(port); return state; } catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 600)); }
  }
  throw new Error("browser did not expose its debugger in time: " + (lastErr ? lastErr.message : "unknown"));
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
    return { x: el.x, y: el.y, tag: el.tag };
  }
  const expr = selector
    ? `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), tag: el.tagName.toLowerCase(), isSelect: el.tagName === 'SELECT', isInput: el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' }; })()`
    : `(() => { const want = ${JSON.stringify(text || "")}; const nodes = document.querySelectorAll('a[href], button, input, select, textarea, [role="button"], [role="link"]'); for (const el of nodes) { const label = (el.getAttribute('aria-label') || el.innerText || el.value || '').trim(); if (label && label.includes(want)) { el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), tag: el.tagName.toLowerCase(), isSelect: el.tagName === 'SELECT', isInput: el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' }; } } return null; })()`;
  const pt = await evalJs(page, expr);
  if (!pt) throw new Error("element not found: " + (selector || text));
  return pt;
}

async function clickPoint(page, x, y) {
  await pageSend(page, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await pageSend(page, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await pageSend(page, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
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
      description: "Launch (or reattach to) the gateway's own Chromium browser (Edge or Chrome) with a persistent profile stored in the gateway state dir: logins survive restarts, and the window is visible so the user can take over or sign in manually at any time. This is a separate browser profile, not the user's everyday browser. Optionally navigate to a URL.",
      inputSchema: { url: z.string().optional().describe("Optional URL to open after launch") },
    },
    wrap(async ({ url }) => {
      await ensureBrowser(config, { allowFresh: true });
      const pages = await refreshPages();
      if (url) {
        const page = currentPage();
        const target = /^https?:\/\//i.test(url) ? url : "https://" + url;
        await pageSend(page, "Page.navigate", { url: target });
        await waitForLoad(page).catch(() => {});
        await refreshPages();
      }
      const cur = state.pages.get(state.current);
      return text({
        running: true,
        mode: {
          browser: state.browserKind || null,
          headless: !!(state.settings && state.settings.headless),
          fresh: !!(state.settings && state.settings.fresh),
          profile: state.profileKind || "gateway",
          clone: state.cloneNote || undefined,
        },
        browser: state.exe,
        port: state.port,
        profileDir: state.profileDir,
        downloadsDir: state.downloadsDir,
        pages: pages.length,
        current: cur ? { url: cur.url, title: cur.title } : null,
      });
    }),
  );

  registerTool(
    "browser_pages",
    {
      title: "List / open / switch browser pages",
      description: "List the controlled browser's pages (tabs). Pass newUrl to open a new page, switchTo (a page number from the list) to make one current, or close (a page number) to close one.",
      inputSchema: {
        newUrl: z.string().optional(),
        switchTo: z.number().int().optional(),
        close: z.number().int().optional(),
      },
    },
    wrap(async ({ newUrl, switchTo, close }) => {
      await ensureBrowser(config);
      let pages = await refreshPages();
      if (newUrl) {
        const target = /^https?:\/\//i.test(newUrl) ? newUrl : "https://" + newUrl;
        const { targetId } = await state.conn.send("Target.createTarget", { url: target });
        state.current = targetId;
        pages = await refreshPages();
        const page = state.pages.get(targetId);
        if (page) await waitForLoad(page).catch(() => {});
        pages = await refreshPages();
      }
      if (typeof close === "number") {
        const rec = pages[close - 1];
        if (!rec) throw new Error("no page number " + close);
        await state.conn.send("Target.closeTarget", { targetId: rec.targetId });
        if (state.current === rec.targetId) state.current = null;
        pages = await refreshPages();
      }
      if (typeof switchTo === "number") {
        const rec = pages[switchTo - 1];
        if (!rec) throw new Error("no page number " + switchTo);
        state.current = rec.targetId;
        await state.conn.send("Target.activateTarget", { targetId: rec.targetId }).catch(() => {});
      }
      pages = await refreshPages();
      return text(pages.map((p, i) => ({
        n: i + 1,
        current: p.targetId === state.current,
        url: p.url,
        title: p.title,
      })));
    }),
  );

  registerTool(
    "browser_navigate",
    {
      title: "Navigate the current page",
      description: "Go to a URL, or move through history: action url (default), back, forward or reload.",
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
        const target = /^https?:\/\//i.test(url) || url.startsWith("data:") || url.startsWith("about:") ? url : "https://" + url;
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
      description: "Read the current page the way an agent should: visible text plus the interactive elements (links, buttons, inputs, selects) with refs like e1, e2 that browser_click and browser_fill accept. Refs reset on navigation, so read again after moving. Recent page console errors are included when present.",
      inputSchema: {},
    },
    wrap(async () => {
      await ensureBrowser(config);
      const page = currentPage();
      const data = await evalJs(page, READ_JS);
      state.elements = (data.elements || []).map((el, i) => ({ ...el, ref: "e" + (i + 1) }));
      const out = {
        url: data.url,
        title: data.title,
        elements: state.elements.map((el) => ({
          ref: el.ref, tag: el.tag, type: el.type || undefined, name: el.name,
          value: el.value || undefined, at: [el.x, el.y],
        })),
        text: data.text,
      };
      if (state.consoleLog.length) out.console = state.consoleLog.slice(-8);
      if (state.lastDialog) { out.lastDialogAutoAccepted = state.lastDialog; state.lastDialog = null; }
      return text(out);
    }),
  );

  registerTool(
    "browser_click",
    {
      title: "Click an element",
      description: "Click an element on the current page, addressed by ref (from browser_read), by CSS selector, or by visible text. Uses real mouse events at the element's center.",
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
      await clickPoint(page, pt.x, pt.y);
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
      description: "Fill an input, textarea or select on the current page, addressed by ref (from browser_read), CSS selector or visible label text. Types like a user (focus, select existing text, insert), so page frameworks see real input events. Set submit=true to press Enter afterwards.",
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
      description: "Send a key or shortcut to the current page, e.g. Enter, Tab, Escape, ctrl+l, ctrl+a, ctrl+shift+t, ArrowDown. Separate multiple keys with spaces in one call to send them in sequence.",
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
      description: "Evaluate JavaScript in the current page and return the value (promises are awaited). The escape hatch for anything the other browser tools do not cover: reading DOM data, calling page functions, extracting structured content.",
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
      description: "Capture the controlled browser's current page as an image (the page itself, not the desktop). fullPage=true captures the whole scrollable page.",
      inputSchema: { fullPage: z.boolean().optional() },
    },
    wrap(async ({ fullPage }) => {
      await ensureBrowser(config);
      const page = currentPage();
      const params = { format: "png" };
      if (fullPage) params.captureBeyondViewport = true;
      const res = await pageSend(page, "Page.captureScreenshot", params, 60000);
      return {
        content: [
          { type: "text", text: "Browser page: " + (page.title || page.url) },
          { type: "image", data: res.data, mimeType: "image/png" },
        ],
      };
    }),
  );

  registerTool(
    "browser_wait",
    {
      title: "Wait for a page condition",
      description: "Wait until a condition holds on the current page: a CSS selector appears, visible text appears, the URL contains a string, or the page finishes loading. Polls until timeoutMs (default 10000, max 60000).",
      inputSchema: {
        selector: z.string().optional(),
        text: z.string().optional(),
        urlContains: z.string().optional(),
        load: z.boolean().optional(),
        timeoutMs: z.number().int().optional(),
      },
    },
    wrap(async ({ selector, text: label, urlContains, load, timeoutMs }) => {
      await ensureBrowser(config);
      const page = currentPage();
      const limit = Math.min(Math.max(timeoutMs || 10000, 500), 60000);
      const deadline = Date.now() + limit;
      let lastUrl = page.url;
      while (Date.now() < deadline) {
        let ok = false;
        if (selector) ok = !!(await evalJs(page, `!!document.querySelector(${JSON.stringify(selector)})`).catch(() => false));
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
    "browser_upload",
    {
      title: "Upload files through a file input",
      description: "Set files on an <input type=file> identified by CSS selector, using absolute paths on this PC. The change event fires as if the user picked the files.",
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
      description: "List files in the controlled browser's download folder (newest first). Files ending in .crdownload are still downloading. Pass waitFor (a filename substring) to wait until that download finishes.",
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
