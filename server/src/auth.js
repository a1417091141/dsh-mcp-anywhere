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

/** Bearer-only auth: query strings and cookies are rejected so tokens never land in logs. */
export function bearerAuth(config, onFail) {
  return (req, res, next) => {
    const header = req.get("authorization") || "";
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (!match || !sameToken(currentToken(config), match[1].trim())) {
      try { onFail?.(req); } catch {}
      res.status(401).json({ error: "unauthorized", hint: "send Authorization: Bearer <token>" });
      return;
    }
    req.gatewayCaller = "主令牌";
    next();
  };
}
