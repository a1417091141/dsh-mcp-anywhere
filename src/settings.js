import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir, DEFAULT_DIR } from "./gateway.js";

const FILE = "settings.json";

export const DEFAULTS = {
  port: 8787,
  /** Loopback by default; set 0.0.0.0 for direct LAN / public-IP access. */
  host: "127.0.0.1",
  timeoutMs: 120000,
  maxBytes: 1048576,
  autostart: false,
  /** Stop the gateway when the host closes (the start side is the autostart flag). */
  followDshStop: false,
  /** Launch the gateway at Windows logon via a scheduled task (no DSH needed). */
  bootAutostart: false,
  /** Optional literal public address; empty means detect it. */
  publicHost: "",
  /** Directory holding the gateway program. */
  dir: DEFAULT_DIR,
  /** Launch the controlled browser headless (no visible window). */
  browserHeadless: false,
  /** How high-risk tools are gated: allow | prompt (panel approval) | deny. */
  dangerPolicy: "allow",
  /** Show a ring + name tag on the cursor while an agent drives mouse/keyboard. */
  cursorIndicator: true,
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
  if (patch.followDshStop !== undefined) next.followDshStop = Boolean(patch.followDshStop);
  if (patch.bootAutostart !== undefined) next.bootAutostart = Boolean(patch.bootAutostart);
  if (patch.publicHost !== undefined) next.publicHost = String(patch.publicHost).trim();
  if (patch.dir !== undefined) {
    const dir = String(patch.dir).trim();
    if (!dir) throw new Error("网关目录不能为空");
    next.dir = dir;
  }
  if (patch.browserHeadless !== undefined) next.browserHeadless = Boolean(patch.browserHeadless);
  if (patch.cursorIndicator !== undefined) next.cursorIndicator = Boolean(patch.cursorIndicator);
  if (patch.dangerPolicy !== undefined) {
    const p = String(patch.dangerPolicy).trim().toLowerCase();
    if (!["allow", "prompt", "deny"].includes(p)) throw new Error("未知高危策略: " + p);
    next.dangerPolicy = p;
  }
  return next;
}

export function loadSettings() {
  const file = settingsPath();
  if (!existsSync(file)) return { ...DEFAULTS };
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    // Keep keys this build does not know about, so a newer settings file
    // survives an older host (and vice versa) instead of being wiped.
    const merged = { ...DEFAULTS, ...raw, ...normalize(raw) };
    // Legacy browser-choice keys are gone: the gateway always uses the
    // system default browser and only the headless toggle remains.
    delete merged.browserExe; delete merged.browserFresh; delete merged.browserDailyProfile; delete merged.followDsh;
    return merged;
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
