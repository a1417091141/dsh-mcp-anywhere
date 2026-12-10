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

/**
 * The request as connection.admit reads it (DSH >= 0.2.3): headers, socket,
 * and an absolute url. Older hosts expose requestRejection(req) instead,
 * which takes the raw request. Either way the host's own fence decides:
 * loopback/trusted authority plus the browser login, the same check DSH's
 * /api runs. Without it any web page open in the user's browser could fetch
 * /gateway-control/key and impersonate the panel.
 */
function admissionFacts(req) {
  const host = req.headers.host ?? "localhost";
  const scheme = req.socket?.encrypted === true ? "https" : "http";
  let url;
  try { url = new URL(req.url ?? "/", scheme + "://" + host).href; }
  catch { url = scheme + "://localhost/"; }
  return { method: req.method ?? "GET", headers: req.headers, socket: req.socket, url };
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

  // connection.admit verifies the browser login through
  // connection.authentication, and Cordis only allows that read from a
  // context that declared it. Declaring both here makes the gate readable
  // on new hosts; on hosts without the registry the scope stays cold and
  // requestRejection (which needs no declaration) is read from ctx instead.
  let gateCtx;
  let gateScope;
  try {
    gateScope = ctx.inject?.(["connection", "connection.authentication"], (loginCtx) => {
      gateCtx = loginCtx;
      return () => { if (gateCtx === loginCtx) gateCtx = undefined; };
    });
  } catch {}

  // Returns an HTTP status when the host refuses this request, else
  // undefined. Fails closed while the connection service is still
  // initializing; a mounted connection with neither gate method is a
  // legacy host with no browser login, where the per-process key remains
  // the only guard, as before.
  function admissionRejection(req) {
    let connection;
    try { connection = (gateCtx ?? ctx).get?.("connection"); }
    catch { return 403; }
    if (connection === undefined) return 503;
    try {
      if (typeof connection.requestRejection === "function") {
        const status = connection.requestRejection(req);
        return typeof status === "number" ? status : undefined;
      }
      if (typeof connection.admit === "function") {
        const answer = connection.admit(admissionFacts(req));
        return typeof answer?.rejection === "number" ? answer.rejection
          : answer === undefined ? 403 : undefined;
      }
    } catch { return 403; }
    return undefined;
  }

  const route = {
    kind: "prefix",
    path: "/gateway-control",
    handler: async (req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      const action = url.pathname.slice("/gateway-control/".length);

      const rejection = admissionRejection(req);
      if (rejection !== undefined) {
        reply(res, rejection, { error: rejection === 401 ? "DSH login required" : "forbidden" });
        return;
      }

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
    try { gateScope?.dispose?.(); } catch {}
    gateCtx = undefined;
  };
}
