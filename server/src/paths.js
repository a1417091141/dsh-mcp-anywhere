import { isAbsolute, resolve as resolvePath, sep } from "node:path";

/** Accept MSYS style /e/py/x and native E:\\py\\x; resolve relatives against root. */
export function toNativePath(input, root) {
  if (typeof input !== "string" || input.length === 0) throw new Error("path must be a non-empty string");
  const msys = /^\/([a-zA-Z])(\/|$)/.exec(input);
  if (msys) return msys[1].toUpperCase() + ":\\" + input.slice(2).replace(/\//g, "\\");
  if (isAbsolute(input)) return input;
  return resolvePath(root, input);
}

/** Root-relative display path, so clients see stable names regardless of drive letters. */
export function displayPath(absolute, root) {
  if (absolute.toLowerCase().startsWith(root.toLowerCase() + sep)) return absolute.slice(root.length + 1).replace(/\\/g, "/");
  return absolute.replace(/\\/g, "/");
}
