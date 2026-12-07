import { clearPersistedLog, getStatus, readToken, startGateway, stopGateway, writeToken } from "../src/gateway.js";
import { applyUpdate as applyUpdateNow, checkUpdate as checkUpdateNow, updateInfo } from "../src/update.js";
import { loadSettings, saveSettings } from "../src/settings.js";
import { detectBrowsers } from "../src/browsers.js";
import { endpointsFor } from "../src/endpoints.js";

/**
 * One operation set for every caller: the panel, the agent tools and the host
 * route all go through these methods so truth never lives in a renderer.
 */
/** Fold the gateway's own /calls + /health into the panel status. */
async function fetchConnections(port) {
  const token = readToken();
  if (!token) return null;
  try {
    const headers = { Authorization: "Bearer " + token };
    const [callsRes, healthRes] = await Promise.all([
      fetch("http://127.0.0.1:" + port + "/calls", { headers, signal: AbortSignal.timeout(2500) }),
      fetch("http://127.0.0.1:" + port + "/health", { signal: AbortSignal.timeout(2500) }),
    ]);
    if (!callsRes.ok) return null;
    const calls = await callsRes.json();
    const health = healthRes.ok ? await healthRes.json().catch(() => null) : null;
    return {
      clients: calls.clients || [],
      sessions: calls.sessions || [],
      tools: calls.tools || [],
      recent: (calls.calls || []).slice(-15).reverse(),
      totalCalls: calls.count || 0,
      uptimeSec: calls.uptimeSec ?? health?.uptimeSec ?? null,
      startedAt: calls.startedAt || health?.startedAt || null,
      version: health?.version || null,
      toolCount: health?.tools ?? null,
      authFails: calls.authFails || [],
      authFailTotal: calls.authFailTotal || 0,
      fullLogBytes: calls.fullLogBytes ?? null,
      lazyTools: calls.lazyTools ?? true,
    };
  } catch { return null; }
}

export class GatewayControl {
  constructor(config = {}) {
    this.config = config;
  }

  settings() {
    return loadSettings();
  }

  /** Persist a settings patch; the caller decides when to restart. */
  updateSettings(patch) {
    const next = saveSettings(patch);
    return { settings: next, restartRequired: true };
  }

  async status() {
    const settings = this.settings();
    const base = await getStatus(settings.port);
    const endpoints = await endpointsFor(settings);
    const connections = await fetchConnections(settings.port);
    return {
      ...base,
      settings,
      endpoints,
      connections,
      browsers: detectBrowsers(),
      update: updateInfo(),
      tokenSet: Boolean(readToken()),
      tokenPreview: readToken() ? readToken().slice(0, 4) + "…" + readToken().slice(-4) : null,
    };
  }

  checkUpdate() { return checkUpdateNow(); }
  applyUpdate() { return applyUpdateNow(); }
  start() {
    const settings = this.settings();
    return startGateway({ dir: settings.dir, port: settings.port, host: settings.host, timeoutMs: settings.timeoutMs, maxBytes: settings.maxBytes, browserExe: settings.browserExe, browserHeadless: settings.browserHeadless, browserFresh: settings.browserFresh, browserDailyProfile: settings.browserDailyProfile });
  }

  stop() {
    return stopGateway(this.settings().port);
  }

  /** Replace the token; a restart is needed before clients see the new one. */
  setToken(token) {
    // Any non-blank token is accepted verbatim. Blank is refused rather than
    // silently replaced, so the caller never thinks a custom value was saved.
    if (typeof token === "string" && token.trim().length === 0) {
      throw new Error("token 不能为空白");
    }
    // The gateway re-reads the token file per request, so this takes effect at once.
    const value = writeToken(token);
    return { token: value, restartRequired: false };
  }

  /** Enable or disable one gateway tool for all sessions. */
  async toggleTool(name, disabled) {
    const settings = this.settings();
    const token = readToken();
    if (!name) throw new Error("缺少工具名");
    if (!token) throw new Error("网关令牌不存在");
    const r = await fetch("http://127.0.0.1:" + settings.port + "/tools/toggle", { method: "POST", headers: { Authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify({ name, disabled: Boolean(disabled) }), signal: AbortSignal.timeout(3000) });
    if (!r.ok) throw new Error("切换工具失败：HTTP " + r.status);
    return r.json().catch(() => ({ ok: true }));
  }

  /** Toggle lazy tools on the running gateway (persisted by the gateway itself). */
  async setLazy(enabled) {
    const settings = this.settings();
    const token = readToken();
    if (!token) throw new Error("网关令牌不存在");
    const r = await fetch("http://127.0.0.1:" + settings.port + "/tools/lazy", { method: "POST", headers: { Authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify({ enabled: Boolean(enabled) }), signal: AbortSignal.timeout(3000) });
    if (!r.ok) throw new Error("切换惰性工具失败：HTTP " + r.status);
    return r.json().catch(() => ({ ok: true }));
  }

  /** Open the complete call log file on this PC with its default app. */
  async openFullLog() {
    const settings = this.settings();
    const token = readToken();
    if (!token) throw new Error("网关令牌不存在");
    const r = await fetch("http://127.0.0.1:" + settings.port + "/full-log/open", { method: "POST", headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(3000) });
    if (!r.ok) throw new Error("打开完整日志失败：HTTP " + r.status);
    return { opened: true };
  }

  /** Clear the complete call log file. */
  async clearFullLog() {
    const settings = this.settings();
    const token = readToken();
    if (!token) throw new Error("网关令牌不存在");
    const r = await fetch("http://127.0.0.1:" + settings.port + "/full-log", { method: "DELETE", headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(3000) });
    if (!r.ok) throw new Error("清空完整日志失败：HTTP " + r.status);
    return { cleared: true };
  }

  /** Kick one live gateway session offline; the client may reconnect. */
  async kickSession(id) {
    const settings = this.settings();
    const token = readToken();
    if (!id) throw new Error("缺少会话 id");
    if (!token) throw new Error("网关令牌不存在");
    const r = await fetch("http://127.0.0.1:" + settings.port + "/sessions/" + encodeURIComponent(id), { method: "DELETE", headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(3000) });
    if (r.status === 404) throw new Error("会话已不存在（可能已断开）");
    if (!r.ok) throw new Error("踢下线失败：HTTP " + r.status);
    return { kicked: id };
  }

  /** Probe the gateway locally and over its public address; a public failure usually means the public IP changed or the router forwarding broke. */
  async selftest() {
    const settings = this.settings();
    const probe = async (url, ms) => {
      const t0 = Date.now();
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
        if (!r.ok) return { ok: false, ms: Date.now() - t0, error: "HTTP " + r.status };
        const j = await r.json().catch(() => null);
        return { ok: Boolean(j && j.ok), ms: Date.now() - t0, version: j?.version ?? null, tools: j?.tools ?? null };
      } catch (e) { return { ok: false, ms: Date.now() - t0, error: e instanceof Error ? e.message : String(e) }; }
    };
    const local = await probe("http://127.0.0.1:" + settings.port + "/health", 3000);
    const endpoints = await endpointsFor(settings);
    const pub = endpoints.public ? await probe(endpoints.public.replace(/\/mcp$/, "/health"), 6000) : null;
    return { local, public: pub, publicUrl: endpoints.public, checkedAt: new Date().toISOString() };
  }

  /** Clear the connection/call log: live via the gateway when it runs, otherwise just the persisted file. */
  async clearLog() {
    const settings = this.settings();
    const token = readToken();
    if (token) {
      try {
        const r = await fetch("http://127.0.0.1:" + settings.port + "/calls", { method: "DELETE", headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(2500) });
        if (r.ok) return { cleared: true };
      } catch {}
    }
    clearPersistedLog();
    return { cleared: true };
  }

  revealToken() {
    return { token: readToken() };
  }

  async restart() {
    const settings = this.settings();
    await stopGateway(settings.port);
    return startGateway({ dir: settings.dir, port: settings.port, host: settings.host, timeoutMs: settings.timeoutMs, maxBytes: settings.maxBytes, browserExe: settings.browserExe, browserHeadless: settings.browserHeadless, browserFresh: settings.browserFresh, browserDailyProfile: settings.browserDailyProfile });
  }
}
