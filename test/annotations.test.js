// Every MCP tool must declare all four behaviour hints with honest values.
// Run with: npm test   (node --test)
import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { buildServer, checkAnnotations, TOOL_HINTS } from "../src/gateway/fsx-server.js";

const config = { root: tmpdir(), stateDir: tmpdir(), timeoutMs: 1000, maxBytes: 1024, browser: { headless: true }, dshProfile: "headless", cursorIndicator: false };

function tools() {
  const server = buildServer(config);
  return { server, list: server._registeredTools };
}

test("every tool declares all four hints as booleans", () => {
  const { server, list } = tools();
  const names = Object.keys(list);
  assert.ok(names.length >= 60, "expected the full tool set, got " + names.length);
  assert.deepEqual(names.sort(), [...server.__toolNames].sort());
  for (const name of names) {
    const a = list[name].annotations;
    assert.ok(a, name + " has no annotations");
    for (const hint of TOOL_HINTS) assert.equal(typeof a[hint], "boolean", name + "." + hint);
    assert.ok(!(a.readOnlyHint && a.destructiveHint), name + " is both read-only and destructive");
    assert.ok(a.title, name + " has no annotations.title");
  }
});

test("known destructive tools are labelled destructive", () => {
  const { list } = tools();
  for (const name of ["delete_path", "shell", "kill_process", "write_text", "write_file_base64", "move_path", "dsh_run", "browser_eval",
    "screenshot"]) {
    assert.equal(list[name].annotations.destructiveHint, true, name);
    assert.equal(list[name].annotations.readOnlyHint, false, name);
    assert.match(list[name].description, /destructive|irreversible|lost/i, name + " description should say it is destructive");
  }
});

test("in-memory screen tools are not destructive", () => {
  const { list } = tools();
  for (const name of ["find_on_screen", "find_color", "find_image"]) {
    assert.equal(list[name].annotations.readOnlyHint, true, name);
    assert.equal(list[name].annotations.destructiveHint, false, name);
    assert.doesNotMatch(list[name].description, /temporary|temp folder/i, name);
  }
  // screenshot_window changes window focus/state, so it is not read-only, but nothing is lost.
  const sw = list.screenshot_window;
  assert.equal(sw.annotations.readOnlyHint, false);
  assert.equal(sw.annotations.destructiveHint, false);
  assert.match(sw.description, /focus/i);
  assert.doesNotMatch(sw.description, /temporary|temp folder/i);
});

test("read-only tools stay read-only", () => {
  const { list } = tools();
  for (const name of ["sys_info", "list_dir", "read_text", "stat_path", "search_text", "find_files", "file_hash", "read_file_base64", "list_windows", "list_processes", "browser_read"]) {
    assert.equal(list[name].annotations.readOnlyHint, true, name);
  }
});

test("checkAnnotations rejects missing or contradictory hints", () => {
  assert.throws(() => checkAnnotations("x", {}));
  assert.throws(() => checkAnnotations("x", { annotations: { readOnlyHint: true } }));
  assert.throws(() => checkAnnotations("x", { annotations: { readOnlyHint: true, destructiveHint: true, idempotentHint: true, openWorldHint: false } }));
  checkAnnotations("x", { annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } });
});
