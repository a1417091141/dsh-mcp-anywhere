import { randomBytes, timingSafeEqual } from "node:crypto";

/**
 * The page reaches the host over the same origin it was served from, so the
 * panel needs no cross-origin machinery. The route is guarded by a per-process
 * key the host hands to the client at boot, never by the gateway's own token.
 */
const NONCE_HEADER = "x-gateway-control";

function sameSecret(a, b) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  return JSON.parse(raw);
}

function reply(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

/**
 * Register the control route once the host's web server is available.
 * The service may not exist while this plugin activates, so this is mounted
 * through ctx.inject rather than a bare lookup that would give up silently.
 */
export function registerRoutes(ctx, service) {
  const webServer = ctx.webServer ?? ctx.get?.("webServer");
  if (!webServer) throw new Error("gateway-control: 宿主 HTTP 服务不可用，无法注册 /gateway-control");

  const controlKey = randomBytes(24).toString("base64url");
  service.controlKey = controlKey;

  let boundPort = null;
  try { boundPort = webServer.port ?? null; } catch {}

  const route = {
    kind: "prefix",
    path: "/gateway-control",
    handler: async (req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      const action = url.pathname.slice("/gateway-control/".length);

      if (req.method === "GET" && action === "key") {
        reply(res, 200, { key: controlKey, port: boundPort });
        return;
      }

      const given = req.headers[NONCE_HEADER];
      if (typeof given !== "string" || !sameSecret(controlKey, given)) {
        reply(res, 403, { error: "forbidden" });
        return;
      }

      try {
        if (req.method === "GET" && action === "status") {
          reply(res, 200, await service.status());
          return;
        }
        if (req.method === "POST") {
          const body = await readJson(req);
          if (action === "start") { reply(res, 200, await service.start()); return; }
          if (action === "stop") { reply(res, 200, await service.stop()); return; }
          if (action === "restart") { reply(res, 200, await service.restart()); return; }
          if (action === "token") { reply(res, 200, service.setToken(body.token)); return; }
          if (action === "reveal") { reply(res, 200, service.revealToken()); return; }
          if (action === "settings") { reply(res, 200, service.updateSettings(body)); return; }
          if (action === "selftest") { reply(res, 200, await service.selftest()); return; }
          if (action === "kick-session") { reply(res, 200, await service.kickSession(body.id)); return; }
          if (action === "toggle-tool") { reply(res, 200, await service.toggleTool(body.name, body.disabled)); return; }
          if (action === "set-lazy") { reply(res, 200, await service.setLazy(body.enabled)); return; }
          if (action === "approve") { reply(res, 200, await service.decideApproval(body.id, body.allow)); return; }
          if (action === "full-log-entries") { reply(res, 200, await service.fullLogEntries(body.limit)); return; }
          if (action === "open-full-log") { reply(res, 200, await service.openFullLog()); return; }
          if (action === "check-update") { reply(res, 200, await service.checkUpdate()); return; }
          if (action === "apply-update") { reply(res, 200, await service.applyUpdate()); return; }
          if (action === "clear-full-log") { reply(res, 200, await service.clearFullLog()); return; }
          if (action === "clear-log") { reply(res, 200, await service.clearLog()); return; }
        }
        reply(res, 404, { error: "未知操作：" + action });
      } catch (error) {
        reply(res, 500, { error: error instanceof Error ? error.message : String(error) });
      }
    },
  };

  const dispose = webServer.register(route);
  return () => {
    service.controlKey = undefined;
    dispose();
  };
}
