import { existsSync } from "node:fs";
import { basename, delimiter, join } from "node:path";

/**
 * Find a standalone Node.js on PATH. Running the gateway on it, rather than on
 * the DeepSeek Harness exe (ELECTRON_RUN_AS_NODE) or DSH's bundled node.exe,
 * keeps DSH's install folder unlocked so DSH can install its own updates.
 * Copies of node inside a DeepSeek Harness folder are skipped for that reason.
 */
export function findSystemNode() {
  const name = process.platform === "win32" ? "node.exe" : "node";
  for (const raw of (process.env.PATH || process.env.Path || "").split(delimiter)) {
    const dir = raw.trim().replace(/^"|"$/g, "");
    if (!dir || /deepseek harness/i.test(dir)) continue;
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** True for a plain Node.js binary (no ELECTRON_RUN_AS_NODE needed). */
export function isPlainNode(exe) {
  return /^node(\.exe)?$/i.test(basename(String(exe || "")));
}
