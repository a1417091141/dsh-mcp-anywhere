import { createReadStream, createWriteStream, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

const SKIP_DIRS = new Set([".git", "node_modules", "__pycache__", ".venv", "dist", "build"]);

export async function readText(filePath, { offset = 1, limit = 400, maxBytes }) {
  const info = await stat(filePath);
  const chunks = [];
  let line = 0;
  let bytes = 0;
  let truncated = false;
  const stream = createReadStream(filePath, { encoding: "utf8" });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  for await (const text of rl) {
    line += 1;
    if (line < offset) continue;
    if (chunks.length >= limit) { truncated = true; break; }
    bytes += Buffer.byteLength(text, "utf8") + 1;
    if (bytes > maxBytes) { truncated = true; break; }
    chunks.push({ line, text });
  }
  rl.close();
  stream.destroy();
  return { path: filePath, bytes: info.size, offset, count: chunks.length, truncated, lines: chunks };
}

export async function writeText(filePath, content, { append = false } = {}) {
  await mkdir(dirname(filePath), { recursive: true });
  if (append) await writeFile(filePath, content, { encoding: "utf8", flag: "a" });
  else await writeFile(filePath, content, { encoding: "utf8" });
  const info = await stat(filePath);
  return { path: filePath, bytes: info.size, mode: append ? "append" : "overwrite" };
}

export async function listDir(dirPath, { recursive = false, maxEntries = 2000 } = {}) {
  const entries = [];
  let truncated = false;
  async function walk(current, depth) {
    const items = await readdir(current, { withFileTypes: true });
    for (const item of items) {
      if (entries.length >= maxEntries) { truncated = true; return; }
      const full = join(current, item.name);
      const isDir = item.isDirectory();
      let size = null;
      let modified = null;
      if (!isDir) {
        try { const s = await stat(full); size = s.size; modified = s.mtime.toISOString(); } catch {}
      }
      entries.push({ name: item.name, path: full, type: isDir ? "dir" : "file", depth, size, modified });
      if (isDir && recursive && !SKIP_DIRS.has(item.name)) await walk(full, depth + 1);
      if (truncated) return;
    }
  }
  await walk(dirPath, 0);
  return { path: dirPath, count: entries.length, truncated, entries };
}

export async function statPath(target) {
  const info = await stat(target);
  return {
    path: target,
    type: info.isDirectory() ? "dir" : "file",
    size: info.size,
    created: info.birthtime.toISOString(),
    modified: info.mtime.toISOString(),
    mode: info.mode.toString(8),
  };
}

export async function deletePath(target, { recursive = false } = {}) {
  const info = await stat(target);
  if (info.isDirectory() && !recursive) throw new Error("target is a directory; pass recursive=true to delete it");
  await rm(target, { recursive, force: false });
  return { path: target, deleted: true, recursive };
}

export async function movePath(from, to) {
  await mkdir(dirname(to), { recursive: true });
  await rename(from, to);
  return { from, to };
}

export async function copyPath(from, to) {
  await mkdir(dirname(to), { recursive: true });
  await copyFile(from, to);
  return { from, to };
}

/** Bounded regex search over a directory tree; skips build dirs and binary-ish files. */
export async function searchTree(rootPath, { pattern, include, maxMatches = 200, maxFileBytes = 2 * 1024 * 1024 }) {
  const regex = new RegExp(pattern, "i");
  const glob = include ? new RegExp("^" + include.replace(/[.+^$(){}|\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "i") : null;
  const matches = [];
  let scanned = 0;
  let truncated = false;
  async function walk(current, depth) {
    if (truncated || depth > 12) return;
    let items;
    try { items = await readdir(current, { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      if (truncated) return;
      if (item.isDirectory()) {
        if (!SKIP_DIRS.has(item.name)) await walk(join(current, item.name), depth + 1);
        continue;
      }
      if (glob && !glob.test(item.name)) continue;
      const full = join(current, item.name);
      let info;
      try { info = await stat(full); } catch { continue; }
      if (info.size > maxFileBytes) continue;
      scanned += 1;
      let text;
      try { text = await readFile(full, "utf8"); } catch { continue; }
      if (text.includes("\u0000")) continue;
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        if (!regex.test(lines[i])) continue;
        if (matches.length >= maxMatches) { truncated = true; return; }
        matches.push({ path: full, line: i + 1, text: lines[i].slice(0, 400) });
      }
    }
  }
  const rootInfo = await stat(rootPath).catch(() => null);
  if (rootInfo && rootInfo.isFile()) {
    // A single file path: scan just that file instead of walking a tree.
    if (rootInfo.size <= maxFileBytes) {
      scanned += 1;
      const text = await readFile(rootPath, "utf8").catch(() => null);
      if (text !== null && !text.includes("\u0000")) {
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i += 1) {
          if (!regex.test(lines[i])) continue;
          if (matches.length >= maxMatches) { truncated = true; break; }
          matches.push({ path: rootPath, line: i + 1, text: lines[i].slice(0, 400) });
        }
      }
    }
  } else {
    await walk(rootPath, 0);
  }
  return { root: rootPath, pattern, filesScanned: scanned, count: matches.length, truncated, matches };
}


/** Recursive file-name glob search; skips build dirs like the other walkers. */
export async function findFiles(rootPath, { pattern, maxResults = 100 } = {}) {
  const glob = new RegExp("^" + String(pattern).replace(/[.+^$(){}|\\]/g, (m) => "\\" + m).replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "i");
  const files = [];
  let truncated = false;
  async function walk(current, depth) {
    if (truncated || depth > 12) return;
    let items;
    try { items = await readdir(current, { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      if (truncated) return;
      const full = join(current, item.name);
      if (item.isDirectory()) {
        if (!SKIP_DIRS.has(item.name)) await walk(full, depth + 1);
        continue;
      }
      if (!glob.test(item.name)) continue;
      let info;
      try { info = await stat(full); } catch { continue; }
      files.push({ path: full, size: info.size, modified: info.mtime.toISOString() });
      if (files.length >= maxResults) { truncated = true; return; }
    }
  }
  await walk(rootPath, 0);
  return { files, truncated };
}
export { existsSync, mkdirSync, statSync, rmSync };
