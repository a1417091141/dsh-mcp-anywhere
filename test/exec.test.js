// Shell output decoding: a cut in the middle of a UTF-8 character must not
// send the whole output down the GBK path.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decode, utf8Core, runProcess } from "../src/gateway/exec.js";

const text = "中文输出正常 hello ✓ 𝄞 末尾";
const bytes = Buffer.from(text, "utf8");

test("decode keeps UTF-8 when the buffer ends mid-character", () => {
  for (let cut = 1; cut < bytes.length; cut++) {
    const out = decode(bytes.subarray(0, cut));
    assert.ok(!out.includes("\uFFFD"), "cut " + cut + " -> " + out);
    assert.ok(text.startsWith(out), "cut " + cut + " -> " + out);
  }
});

test("decode keeps UTF-8 when the buffer starts mid-character (job tail)", () => {
  for (let cut = 1; cut < bytes.length; cut++) {
    const out = decode(bytes.subarray(cut));
    assert.ok(!out.includes("\uFFFD"), "cut " + cut + " -> " + out);
    assert.ok(text.endsWith(out), "cut " + cut + " -> " + out);
  }
});

test("utf8Core leaves complete buffers alone", () => {
  assert.equal(utf8Core(bytes), bytes);
  assert.equal(utf8Core(Buffer.from("plain ascii")).toString(), "plain ascii");
});

test("decode still falls back to GBK for real GBK output", { skip: (() => { try { new TextDecoder("gbk"); return false; } catch { return "no GBK decoder in this Node build"; } })() }, () => {
  // "中文" in GBK
  const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]);
  assert.equal(decode(gbk), "中文");
});

test("runProcess truncated at maxBytes mid-character stays readable", async () => {
  const script = "process.stdout.write('中'.repeat(100))";
  const r = await runProcess(process.execPath, ["-e", script], { timeoutMs: 20000, maxBytes: 100, env: {} });
  assert.equal(r.truncated, true);
  assert.ok(!r.stdout.includes("\uFFFD"), r.stdout);
  assert.equal(r.stdout, "中".repeat(33));
});
