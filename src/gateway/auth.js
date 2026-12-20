import { timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

function sameToken(expected, actual) {
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Read the token fresh on every request. A running gateway must accept a token
 * that was rotated while it was up, without requiring a restart.
 */
function currentToken(config) {
  if (config.tokenFile && existsSync(config.tokenFile)) {
    const saved = readFileSync(config.tokenFile, "utf8").trim();
    if (saved.length > 0) return saved;
  }
  return config.token;
}

const LOOPBACK = /^(::1|127\.\d+\.\d+\.\d+|::ffff:127\.\d+\.\d+\.\d+)$/;

/**
 * Who is calling, for logging and throttling. The socket address is the truth;
 * X-Forwarded-For is only believed when the socket is loopback, i.e. the
 * request came through a local reverse proxy or tunnel (frp, cloudflared,
 * Caddy, nginx) that sets it. A remote caller cannot spoof its key that way.
 */
export function clientAddress(req) {
  const sock = String((req.socket && req.socket.remoteAddress) || "").replace(/^::ffff:/, "");
  const xff = String((req.headers && req.headers["x-forwarded-for"]) || "").split(",")[0].trim().replace(/^::ffff:/, "");
  if (LOOPBACK.test(sock) && xff) return { ip: xff, via: "proxy", local: false };
  return { ip: sock, via: "direct", local: LOOPBACK.test(sock) };
}

/**
 * Failed-token throttle: after `maxFails` bad tokens from one address within
 * `windowMs`, that address gets 429 for `blockMs` without its token being
 * checked. Direct loopback callers (the local DSH bridge, the panel) are never
 * blocked, so the owner cannot lock themselves out.
 */
export function createAuthLimiter({ maxFails = 10, windowMs = 10 * 60 * 1000, blockMs = 15 * 60 * 1000 } = {}) {
  const fails = new Map(); // ip -> { times: number[], blockedUntil: number }
  const sweep = (now) => {
    if (fails.size < 2000) return;
    for (const [ip, f] of fails) if (f.blockedUntil < now && (!f.times.length || now - f.times[f.times.length - 1] > windowMs)) fails.delete(ip);
  };
  return {
    blockedFor(addr, now = Date.now()) {
      if (addr.local) return 0;
      const f = fails.get(addr.ip);
      return f && f.blockedUntil > now ? f.blockedUntil - now : 0;
    },
    fail(addr, now = Date.now()) {
      if (addr.local) return false;
      sweep(now);
      const f = fails.get(addr.ip) || { times: [], blockedUntil: 0 };
      f.times = f.times.filter((t) => now - t < windowMs);
      f.times.push(now);
      let blocked = false;
      if (f.times.length >= maxFails) { f.blockedUntil = now + blockMs; f.times = []; blocked = true; }
      fails.set(addr.ip, f);
      return blocked;
    },
    succeed(addr) { if (!addr.local) fails.delete(addr.ip); },
    snapshot(now = Date.now()) {
      return [...fails.entries()].filter(([, f]) => f.blockedUntil > now).map(([ip, f]) => ({ ip, until: new Date(f.blockedUntil).toISOString() }));
    },
    unblock(ip) { return fails.delete(ip); },
  };
}

/** True when the request carries the current bearer token. Does not count
 * as a failed attempt either way: for routes that answer less, not refuse. */
export function hasValidToken(config, req) {
  const header = (typeof req.get === "function" ? req.get("authorization") : req.headers?.authorization) || "";
  const match = /^Bearer\s+(.+)$/i.exec(String(header).trim());
  return Boolean(match && sameToken(currentToken(config), match[1].trim()));
}

/** Bearer-only auth: query strings and cookies are rejected so tokens never land in logs. */
export function bearerAuth(config, onFail, limiter) {
  return (req, res, next) => {
    const addr = clientAddress(req);
    const wait = limiter ? limiter.blockedFor(addr) : 0;
    if (wait > 0) {
      res.set("Retry-After", String(Math.ceil(wait / 1000)));
      res.status(429).json({ error: "too_many_failed_attempts", retryAfterSec: Math.ceil(wait / 1000) });
      return;
    }
    const header = req.get("authorization") || "";
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (!match || !sameToken(currentToken(config), match[1].trim())) {
      const blocked = limiter ? limiter.fail(addr) : false;
      try { onFail?.(req, { ...addr, blocked }); } catch {}
      res.status(401).json({ error: "unauthorized", hint: "send Authorization: Bearer <token>" });
      return;
    }
    limiter?.succeed(addr);
    req.gatewayCaller = "主令牌";
    next();
  };
}
