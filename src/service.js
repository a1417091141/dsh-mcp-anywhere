import { clearPersistedLog, getStatus, readToken, startGateway, stopGateway, writeToken } from "../src/gateway.js";
import { applyUpdate as applyUpdateNow, checkUpdate as checkUpdateNow, updateInfo } from "../src/update.js";
import { loadSettings, saveSettings } from "../src/settings.js";
import { applyBootAutostart } from "../src/boot-autostart.js";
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
      fetch("http://127.0.0.1:" + port + "/health", { headers, signal: AbortSignal.timeout(2500) }),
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
      dangerPolicy: calls.dangerPolicy ?? null,
      approvals: calls.approvals || [],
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

  /** Persist a settings patch; the caller decides when to restart.
   * The danger policy is the exception: it is pushed to the running
   * gateway immediately, no restart needed. */
  async updateSettings(patch) {
    const next = saveSettings(patch);
    if (next.bootAutostart || (patch && patch.bootAutostart !== undefined)) applyBootAutostart(next);
    if (patch && patch.dangerPolicy !== undefined) {
      try { await this.setDangerPolicy(next.dangerPolicy); } catch { /* gateway stopped: the launch env applies it next start */ }
    }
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
      update: updateInfo(),
      tokenSet: Boolean(readToken()),
      tokenPreview: readToken() ? readToken().slice(0, 4) + "…" + readToken().slice(-4) : null,
    };
  }

  checkUpdate() { return checkUpdateNow(); }
  applyUpdate() { return applyUpdateNow(); }
  start() {
    const settings = this.settings();
    return startGateway({ dir: settings.dir, port: settings.port, host: settings.host, timeoutMs: settings.timeoutMs, maxBytes: settings.maxBytes, browserHeadless: settings.browserHeadless, dangerPolicy: settings.dangerPolicy, cursorIndicator: settings.cursorIndicator });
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

  /** Set the high-risk policy on the running gateway (it persists it too). */
  async setDangerPolicy(policy) {
    const settings = this.settings();
    const token = readToken();
    if (!token) throw new Error("网关令牌不存在");
    const r = await fetch("http://127.0.0.1:" + settings.port + "/danger-policy", { method: "POST", headers: { Authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify({ policy }), signal: AbortSignal.timeout(3000) });
    if (!r.ok) throw new Error("设置高危策略失败：HTTP " + r.status);
    return r.json().catch(() => ({ ok: true }));
  }

  /** The owner's allow/deny decision on one parked high-risk call. */
  async decideApproval(id, allow) {
    const settings = this.settings();
    const token = readToken();
    if (!id) throw new Error("缺少批准 id");
    if (!token) throw new Error("网关令牌不存在");
    const r = await fetch("http://127.0.0.1:" + settings.port + "/approvals/" + encodeURIComponent(id), { method: "POST", headers: { Authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify({ allow: Boolean(allow) }), signal: AbortSignal.timeout(3000) });
    if (r.status === 404) throw new Error("这条请求已不存在（可能已超时或已被处理）");
    if (!r.ok) throw new Error("提交批准失败：HTTP " + r.status);
    return { decided: id, allow: Boolean(allow) };
  }

  /** Recent full-log entries, parsed for the panel's readable log view. */
  async fullLogEntries(limit) {
    const settings = this.settings();
    const token = readToken();
    if (!token) throw new Error("网关令牌不存在");
    const r = await fetch("http://127.0.0.1:" + settings.port + "/full-log", { headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error("读取完整日志失败：HTTP " + r.status);
    const j = await r.json().catch(() => null);
    const lines = String(j?.content || "").split("\n").filter(Boolean);
    const want = Math.min(Math.max(Number(limit) || 150, 1), 500);
    const entries = [];
    for (const line of lines.slice(-want)) { try { entries.push(JSON.parse(line)); } catch {} }
    entries.reverse();
    return { entries, totalLines: j?.lines ?? lines.length, size: j?.size ?? 0 };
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
    const probe = async (url, ms, headers = {}) => {
      const t0 = Date.now();
      try {
        const r = await fetch(url, { headers, signal: AbortSignal.timeout(ms) });
        if (!r.ok) return { ok: false, ms: Date.now() - t0, error: "HTTP " + r.status };
        const j = await r.json().catch(() => null);
        return { ok: Boolean(j && j.ok), ms: Date.now() - t0, version: j?.version ?? null, tools: j?.tools ?? null };
      } catch (e) { return { ok: false, ms: Date.now() - t0, error: e instanceof Error ? e.message : String(e) }; }
    };
    // The token only goes to the loopback probe; the public probe stays anonymous.
    const token = readToken();
    const local = await probe("http://127.0.0.1:" + settings.port + "/health", 3000, token ? { Authorization: "Bearer " + token } : {});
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
    return startGateway({ dir: settings.dir, port: settings.port, host: settings.host, timeoutMs: settings.timeoutMs, maxBytes: settings.maxBytes, browserHeadless: settings.browserHeadless, dangerPolicy: settings.dangerPolicy });
  }
}
