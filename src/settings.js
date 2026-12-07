import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir, DEFAULT_DIR } from "./gateway.js";

const FILE = "settings.json";

export const DEFAULTS = {
  port: 8787,
  host: "0.0.0.0",
  timeoutMs: 120000,
  maxBytes: 1048576,
  autostart: false,
  /** Optional literal public address; empty means detect it. */
  publicHost: "",
  /** Directory holding the gateway program. */
  dir: DEFAULT_DIR,
};

const LIMITS = {
  port: [1, 65535],
  timeoutMs: [1000, 3600000],
  maxBytes: [1024, 268435456],
};

function settingsPath() {
  return join(stateDir(), FILE);
}

function clampInt(name, value) {
  const [min, max] = LIMITS[name];
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(name + " 必须介于 " + min + " 和 " + max + " 之间");
  return n;
}

/** Normalize a caller-supplied patch; unknown keys are dropped, bad values throw. */
export function normalize(patch = {}) {
  const next = {};
  if (patch.port !== undefined) next.port = clampInt("port", patch.port);
  if (patch.timeoutMs !== undefined) next.timeoutMs = clampInt("timeoutMs", patch.timeoutMs);
  if (patch.maxBytes !== undefined) next.maxBytes = clampInt("maxBytes", patch.maxBytes);
  if (patch.host !== undefined) {
    const host = String(patch.host).trim();
    if (!host) throw new Error("监听地址不能为空");
    next.host = host;
  }
  if (patch.autostart !== undefined) next.autostart = Boolean(patch.autostart);
  if (patch.publicHost !== undefined) next.publicHost = String(patch.publicHost).trim();
  if (patch.dir !== undefined) {
    const dir = String(patch.dir).trim();
    if (!dir) throw new Error("网关目录不能为空");
    next.dir = dir;
  }
  return next;
}

export function loadSettings() {
  const file = settingsPath();
  if (!existsSync(file)) return { ...DEFAULTS };
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    return { ...DEFAULTS, ...normalize(raw) };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(patch) {
  const current = loadSettings();
  const next = { ...current, ...normalize(patch) };
  const dir = stateDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(settingsPath(), JSON.stringify(next, null, 2) + "\n");
  return next;
}

export { settingsPath };
