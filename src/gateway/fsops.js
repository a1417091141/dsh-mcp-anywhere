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

/** Read raw bytes as base64, by byte range, so binary files (images, zips,
 * installers) can be pulled in chunks. The chunk is capped by maxBytes. */
export async function readBase64(filePath, { offset = 0, length, maxBytes }) {
  const info = await stat(filePath);
  if (info.isDirectory()) throw new Error("path is a directory");
  const cap = Math.max(1, Math.min(length ?? maxBytes, maxBytes));
  const start = Math.min(Math.max(0, offset), info.size);
  const end = Math.min(info.size, start + cap);
  const { open } = await import("node:fs/promises");
  const fh = await open(filePath, "r");
  try {
    const buf = Buffer.alloc(end - start);
    let read = 0;
    while (read < buf.length) {
      const r = await fh.read(buf, read, buf.length - read, start + read);
      if (r.bytesRead === 0) break;
      read += r.bytesRead;
    }
    return { path: filePath, size: info.size, offset: start, bytes: read, nextOffset: start + read, eof: start + read >= info.size, data: buf.subarray(0, read).toString("base64") };
  } finally { await fh.close(); }
}

/** Write base64 bytes: overwrite, append, or at a byte offset (resumable
 * chunked upload). Returns the file size, and its SHA256 when asked. */
export async function writeBase64(filePath, data, { mode = "overwrite", offset, sha256 = false } = {}) {
  const clean = String(data).replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) throw new Error("data is not valid base64");
  const buf = Buffer.from(clean, "base64");
  await mkdir(dirname(filePath), { recursive: true });
  const { open } = await import("node:fs/promises");
  if (offset !== undefined) {
    const fh = await open(filePath, existsSync(filePath) ? "r+" : "w+");
    try { await fh.write(buf, 0, buf.length, offset); } finally { await fh.close(); }
  } else if (mode === "append") await writeFile(filePath, buf, { flag: "a" });
  else await writeFile(filePath, buf);
  const info = await stat(filePath);
  const out = { path: filePath, wrote: buf.length, size: info.size, mode: offset !== undefined ? "offset" : mode };
  if (sha256) out.sha256 = await hashFile(filePath, "sha256");
  return out;
}

export async function hashFile(filePath, algorithm = "sha256") {
  const { createHash } = await import("node:crypto");
  const hash = createHash(algorithm);
  await new Promise((ok, bad) => {
    const s = createReadStream(filePath);
    s.on("data", (c) => hash.update(c));
    s.on("end", ok);
    s.on("error", bad);
  });
  return hash.digest("hex");
}

/** Download a URL straight to a file on this PC (streams, no size cap beyond
 * maxSize). Writes to a .part file first and renames on success. */
export async function downloadUrl(url, filePath, { timeoutMs = 600000, maxSize, headers, expectSha256 } = {}) {
  let u;
  try { u = new URL(url); } catch { throw new Error("invalid url"); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("only http and https urls are supported");
  await mkdir(dirname(filePath), { recursive: true });
  const part = filePath + ".part";
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const started = Date.now();
  try {
    const res = await fetch(u, { signal: ctrl.signal, headers: headers || {}, redirect: "follow" });
    if (!res.ok || !res.body) throw new Error("HTTP " + res.status + " " + res.statusText);
    const declared = Number(res.headers.get("content-length")) || null;
    if (maxSize && declared && declared > maxSize) throw new Error("file is " + declared + " bytes, over maxSize " + maxSize);
    const { createHash } = await import("node:crypto");
    const hash = createHash("sha256");
    const out = createWriteStream(part);
    let size = 0;
    try {
      for await (const chunk of res.body) {
        size += chunk.length;
        if (maxSize && size > maxSize) throw new Error("download exceeded maxSize " + maxSize);
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise((ok) => out.once("drain", ok));
      }
      await new Promise((ok, bad) => out.end((e) => (e ? bad(e) : ok())));
    } catch (e) {
      out.destroy();
      throw e;
    }
    const digest = hash.digest("hex");
    if (expectSha256 && digest.toLowerCase() !== String(expectSha256).toLowerCase()) throw new Error("sha256 mismatch: got " + digest);
    await rm(filePath, { force: true });
    await rename(part, filePath);
    return { path: filePath, bytes: size, sha256: digest, contentType: res.headers.get("content-type") || null, durationMs: Date.now() - started };
  } catch (e) {
    try { rmSync(part, { force: true }); } catch {}
    if (e && e.name === "AbortError") throw new Error("download timed out after " + timeoutMs + " ms");
    throw e;
  } finally { clearTimeout(timer); }
}
