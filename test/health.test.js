// /health: liveness for anyone, details only with the bearer token.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/gateway/fsx-server.js";
import { APP } from "../src/gateway/config.js";

const stateDir = mkdtempSync(join(tmpdir(), "dshmcp-test-"));
const config = { root: tmpdir(), stateDir, token: "test-token-0123456789", tokenSource: "env", tokenFile: null, timeoutMs: 1000, maxBytes: 1024, browser: { headless: true }, dshProfile: "headless", cursorIndicator: false, maxSessions: 2, sessionIdleMs: 60000 };

async function withServer(fn) {
  const app = createApp(config);
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  try { return await fn("http://127.0.0.1:" + server.address().port); }
  finally { server.closeAllConnections?.(); await new Promise((r) => server.close(r)); }
}

test("/health without a token returns only ok and version", async () => {
  await withServer(async (base) => {
    const r = await fetch(base + "/health");
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { ok: true, version: APP.version });
    const bad = await fetch(base + "/health", { headers: { Authorization: "Bearer wrong" } });
    assert.deepEqual(await bad.json(), { ok: true, version: APP.version });
  });
});

test("/health with the token returns details", async () => {
  await withServer(async (base) => {
    const r = await fetch(base + "/health", { headers: { Authorization: "Bearer " + config.token } });
    const j = await r.json();
    assert.equal(j.ok, true);
    assert.equal(j.version, APP.version);
    assert.equal(j.root, config.root);
    assert.equal(j.tokenSource, "env");
    assert.ok(j.tools >= 60 && Array.isArray(j.toolNames));
  });
});

test("sessions are capped: the least recently used one is evicted", async () => {
  await withServer(async (base) => {
    const init = async (name) => {
      const r = await fetch(base + "/mcp", {
        method: "POST",
        headers: { Authorization: "Bearer " + config.token, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name, version: "1" } } }),
      });
      await r.text();
      return r.headers.get("mcp-session-id");
    };
    const ids = [];
    for (const n of ["a", "b", "c"]) { ids.push(await init(n)); await new Promise((r) => setTimeout(r, 5)); }
    assert.ok(ids.every(Boolean));
    const h = await (await fetch(base + "/health", { headers: { Authorization: "Bearer " + config.token } })).json();
    assert.equal(h.maxSessions, 2);
    assert.equal(h.sessions, 2);
  });
});
