// Desktop control tools: screenshot, mouse, keyboard, windows, processes
// and clipboard. Everything runs through PowerShell plus user32 P/Invoke, so
// the gateway needs no new native dependencies. This only works because the
// gateway process lives in the user's interactive session (see
// start-gateway.ps1); a Windows service could not capture the screen or
// inject input this way.
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { displayPath, toNativePath } from "./paths.js";
import { z } from "zod";
import { runProcess } from "./exec.js";
import { spawn } from "node:child_process";

const PS_ARGS = ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"];
const PS_ARGS_STA = ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-Command"];

// C# helper compiled on the fly by Add-Type inside each PowerShell call.
// TypeText uses SendInput with KEYEVENTF_UNICODE, which types any text
// (including CJK) one UTF-16 code unit at a time.
const CS_SOURCE = `
using System;
using System.Runtime.InteropServices;
public static class Desk {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, int data, IntPtr extra);
  [DllImport("user32.dll")] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion U; }
  [StructLayout(LayoutKind.Explicit)] public struct InputUnion {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
    [FieldOffset(0)] public HARDWAREINPUT hi;
  }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL; public ushort wParamH; }
  static INPUT Key(ushort vk, ushort scan, uint flags) {
    INPUT i = new INPUT();
    i.type = 1;
    i.U.ki = new KEYBDINPUT { wVk = vk, wScan = scan, dwFlags = flags, time = 0, dwExtraInfo = IntPtr.Zero };
    return i;
  }
  public static void TypeText(string s) {
    foreach (char c in s) {
      var pair = new INPUT[] { Key(0, c, 0x0004), Key(0, c, 0x0004 | 0x0002) };
      SendInput(2, pair, Marshal.SizeOf(typeof(INPUT)));
    }
  }
  public static void Keys(ushort[] vks, bool[] ext) {
    int n = vks.Length;
    var inputs = new INPUT[n * 2];
    for (int i = 0; i < n; i++) inputs[i] = Key(vks[i], 0, ext[i] ? 0x0001u : 0u);
    for (int i = 0; i < n; i++) inputs[n + i] = Key(vks[n - 1 - i], 0, (ext[n - 1 - i] ? 0x0001u : 0u) | 0x0002u);
    SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
  }
  public static void Move(int x, int y) { SetCursorPos(x, y); }
  public static void MouseFlags(uint flags, int data) { mouse_event(flags, 0, 0, data, IntPtr.Zero); }
  public static string Cursor() { POINT p; GetCursorPos(out p); return p.X + "," + p.Y; }
  public static void Focus(long handle) { IntPtr h = new IntPtr(handle); ShowWindow(h, 9); SetForegroundWindow(h); }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr wp, IntPtr lp);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  public static string Rect(long handle) { IntPtr h = new IntPtr(handle); RECT r; if (!GetWindowRect(h, out r)) return ""; return r.Left + "," + r.Top + "," + (r.Right - r.Left) + "," + (r.Bottom - r.Top); }

  public static void Glide(int tx, int ty, int ms) {
    POINT p; GetCursorPos(out p);
    int steps = Math.Max(4, ms / 16);
    for (int i = 1; i <= steps; i++) {
      int x = p.X + (int)((tx - p.X) * (double)i / steps);
      int y = p.Y + (int)((ty - p.Y) * (double)i / steps);
      SetCursorPos(x, y);
      System.Threading.Thread.Sleep(Math.Max(1, ms / steps));
    }
    SetCursorPos(tx, ty);
  }
  static byte[] GrayOf(System.Drawing.Bitmap bmp) {
    int w = bmp.Width, h = bmp.Height;
    var rect = new System.Drawing.Rectangle(0, 0, w, h);
    var data = bmp.LockBits(rect, System.Drawing.Imaging.ImageLockMode.ReadOnly, System.Drawing.Imaging.PixelFormat.Format32bppArgb);
    int stride = data.Stride;
    var buf = new byte[stride * h];
    System.Runtime.InteropServices.Marshal.Copy(data.Scan0, buf, 0, buf.Length);
    bmp.UnlockBits(data);
    var g = new byte[w * h];
    for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) {
      int i = y * stride + x * 4;
      g[y * w + x] = (byte)(buf[i + 2] * 0.299 + buf[i + 1] * 0.587 + buf[i] * 0.114);
    }
    return g;
  }
  public static string FindColor(string path, int tr, int tg, int tb, int tol, int maxResults) {
    using (var fs = new System.IO.FileStream(path, System.IO.FileMode.Open, System.IO.FileAccess.Read))
    using (var bmp = new System.Drawing.Bitmap(fs)) {
      int w = bmp.Width, h = bmp.Height;
      var rect = new System.Drawing.Rectangle(0, 0, w, h);
      var data = bmp.LockBits(rect, System.Drawing.Imaging.ImageLockMode.ReadOnly, System.Drawing.Imaging.PixelFormat.Format32bppArgb);
      int stride = data.Stride;
      var buf = new byte[stride * h];
      System.Runtime.InteropServices.Marshal.Copy(data.Scan0, buf, 0, buf.Length);
      bmp.UnlockBits(data);
      var hits = new System.Collections.Generic.List<string>();
      long total = 0;
      for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) {
        int i = y * stride + x * 4;
        if (Math.Abs(buf[i + 2] - tr) <= tol && Math.Abs(buf[i + 1] - tg) <= tol && Math.Abs(buf[i] - tb) <= tol) {
          total++;
          if (hits.Count < maxResults) hits.Add(x + "," + y);
        }
      }
      return string.Join(";", hits) + "|" + total;
    }
  }
  public static string FindImage(string hayPath, string tplPath, double threshold, int maxResults) {
    using (var fs1 = new System.IO.FileStream(hayPath, System.IO.FileMode.Open, System.IO.FileAccess.Read))
    using (var fs2 = new System.IO.FileStream(tplPath, System.IO.FileMode.Open, System.IO.FileAccess.Read))
    using (var hay = new System.Drawing.Bitmap(fs1))
    using (var tpl = new System.Drawing.Bitmap(fs2)) {
      int hw = hay.Width, hh = hay.Height, tw = tpl.Width, th = tpl.Height;
      if (tw > hw || th > hh) return "|0";
      var hg = GrayOf(hay); var tg = GrayOf(tpl);
      int sample = Math.Max(1, Math.Min(tw, th) / 24);
      int ds = 3;
      var cand = new System.Collections.Generic.List<double[]>();
      for (int cy = 0; cy * ds + th < hh; cy++) {
        for (int cx = 0; cx * ds + tw < hw; cx++) {
          long diff = 0; int n = 0;
          for (int ty = 0; ty < th; ty += sample * ds) for (int tx = 0; tx < tw; tx += sample * ds) {
            diff += Math.Abs(hg[(cy * ds + ty) * hw + (cx * ds + tx)] - tg[ty * tw + tx]); n++;
          }
          double sim = 1.0 - (diff / (double)(n * 255));
          if (sim > threshold - 0.08) cand.Add(new double[] { sim, cx * ds, cy * ds });
        }
      }
      cand.Sort((a, b) => b[0].CompareTo(a[0]));
      var hits = new System.Collections.Generic.List<string>();
      var used = new System.Collections.Generic.List<int[]>();
      foreach (var c in cand) {
        if (hits.Count >= maxResults) break;
        int bx = (int)c[1], by = (int)c[2];
        double best = -1; int bestX = bx, bestY = by;
        for (int oy = -ds; oy <= ds; oy++) for (int ox = -ds; ox <= ds; ox++) {
          int x0 = bx + ox, y0 = by + oy;
          if (x0 < 0 || y0 < 0 || x0 + tw > hw || y0 + th > hh) continue;
          long diff = 0; int n = 0;
          for (int ty = 0; ty < th; ty += sample) for (int tx = 0; tx < tw; tx += sample) {
            diff += Math.Abs(hg[(y0 + ty) * hw + (x0 + tx)] - tg[ty * tw + tx]); n++;
          }
          double sim = 1.0 - (diff / (double)(n * 255));
          if (sim > best) { best = sim; bestX = x0; bestY = y0; }
        }
        if (best < threshold) continue;
        bool dup = false;
        foreach (var u in used) if (Math.Abs(u[0] - bestX) < tw / 2 && Math.Abs(u[1] - bestY) < th / 2) { dup = true; break; }
        if (dup) continue;
        used.Add(new int[] { bestX, bestY });
        hits.Add(bestX + "," + bestY + "," + Math.Round(best, 3));
      }
      return string.Join(";", hits) + "|" + hits.Count;
    }
  }
}
`;

const CS_PRELUDE = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -TypeDefinition ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:DSK_CS))) -Language CSharp -ReferencedAssemblies System.Drawing",
].join("\n");

const KEYMAP_PS = `
$names = @{ enter=13; tab=9; esc=27; escape=27; space=32; backspace=8; delete=46; del=46; insert=45; home=36; end=35; pageup=33; pagedown=34; up=38; down=40; left=37; right=39; ctrl=17; control=17; alt=18; shift=16; win=91; windows=91; capslock=20; printscreen=44; pause=19; scrolllock=145; numlock=144 }
$extended = @('delete','insert','home','end','pageup','pagedown','up','down','left','right','win','windows')
$vks = @(); $ext = @()
foreach ($p in ($env:DSK_KEYS -split '\\+')) {
  $k = $p.Trim().ToLower()
  if ($names.ContainsKey($k)) { $v = $names[$k] }
  elseif ($k -match '^f([1-9]|1[0-2])$') { $v = 111 + [int]$Matches[1] }
  elseif ($k.Length -eq 1) { $v = [int][char]::ToUpper($k[0]) }
  else { throw "unknown key: $k" }
  $vks += $v; $ext += ($extended -contains $k)
}
[Desk]::Keys([uint16[]]$vks, [bool[]]$ext)
`;


// ---- Persistent PowerShell helper --------------------------------------
// Every desktop call used to spawn a fresh powershell.exe and recompile the
// Desk C# type inside it, roughly a second of overhead per call. Instead a
// single long-lived STA helper compiles the type once and executes the same
// scripts, spoken to over base64 JSON lines on stdin/stdout. Any helper-level
// failure falls back to the one-shot spawn (runPsOnce), so the helper can
// only make calls faster, never break them. The one exception is a timeout:
// the script may have partially run, so it is reported, never retried.
const CS_ADDTYPE_LINE = "Add-Type -TypeDefinition ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:DSK_CS))) -Language CSharp -ReferencedAssemblies System.Drawing";

const HELPER_BOOT = `
$ErrorActionPreference = 'Continue'
try { Add-Type -TypeDefinition ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:DSK_CS))) -Language CSharp -ReferencedAssemblies System.Drawing } catch {}
$script:seenEnv = @{}
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Length -eq 0) { continue }
  $id = 0; $ok = $true; $outText = ''
  try {
    $req = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line)) | ConvertFrom-Json
    $id = $req.id
    foreach ($k in @($script:seenEnv.Keys)) {
      if (-not $req.env.PSObject.Properties[$k]) { [Environment]::SetEnvironmentVariable($k, $null, 'Process'); $script:seenEnv.Remove($k) }
    }
    foreach ($p in $req.env.PSObject.Properties) { [Environment]::SetEnvironmentVariable($p.Name, [string]$p.Value, 'Process'); $script:seenEnv[$p.Name] = $true }
    $scriptText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($req.script64))
    $sb = [ScriptBlock]::Create($scriptText)
    $prev = $ErrorActionPreference
    try { $outText = (& $sb 2>&1 | Out-String) } catch { $ok = $false; $outText = $_.Exception.Message }
    $ErrorActionPreference = $prev
  } catch { $ok = $false; $outText = $_.Exception.Message }
  $resp = @{ id = $id; ok = $ok; out = $outText } | ConvertTo-Json -Compress
  [Console]::Out.WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($resp)))
  [Console]::Out.Flush()
}
`;

let psHelper = null;

function helperSpawn(config) {
  const proc = spawn("powershell.exe", [...PS_ARGS_STA, HELPER_BOOT], {
    cwd: config.root,
    env: { ...process.env, ...csEnv() },
    windowsHide: true,
  });
  const h = { proc, seq: 0, pending: new Map(), buf: "" };
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (chunk) => {
    h.buf += chunk;
    let idx;
    while ((idx = h.buf.indexOf("\n")) >= 0) {
      const line = h.buf.slice(0, idx).trim();
      h.buf = h.buf.slice(idx + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(Buffer.from(line, "base64").toString("utf8"));
        const entry = h.pending.get(msg.id);
        if (entry) {
          h.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.ok) entry.resolve((msg.out || "").trim());
          else entry.reject(new Error("powershell failed: " + (msg.out || "").slice(0, 600)));
        }
      } catch { /* keep going */ }
    }
  });
  const onDead = () => {
    for (const entry of h.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("powershell helper exited"));
    }
    h.pending.clear();
    if (psHelper === h) psHelper = null;
  };
  proc.on("exit", onDead);
  proc.on("error", onDead);
  psHelper = h;
  return h;
}

function runPsHelper(config, script, env, timeoutMs) {
  const h = psHelper && psHelper.proc.exitCode === null && !psHelper.proc.killed ? psHelper : helperSpawn(config);
  const id = ++h.seq;
  const payload = Buffer.from(JSON.stringify({
    id,
    script64: Buffer.from(script, "utf8").toString("base64"),
    env,
  }), "utf8").toString("base64");
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      h.pending.delete(id);
      try { h.proc.kill("SIGKILL"); } catch { /* gone */ }
      if (psHelper === h) psHelper = null;
      reject(new Error("powershell timed out after " + timeoutMs + "ms"));
    }, timeoutMs);
    h.pending.set(id, { resolve, reject, timer });
    h.proc.stdin.write(payload + "\n", (err) => {
      if (err) {
        h.pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  });
}

async function runPs(config, script, env = {}, { sta = false, timeoutMs = 60000 } = {}) {
  if (process.platform !== "win32") throw new Error("desktop tools require Windows");
  const stripped = script.split(CS_ADDTYPE_LINE).join("");
  try {
    return await runPsHelper(config, stripped, env, timeoutMs);
  } catch (e) {
    if (/timed out/.test(e.message || "")) throw e;
    return runPsOnce(config, script, env, { sta, timeoutMs });
  }
}

async function runPsOnce(config, script, env = {}, { sta = false, timeoutMs = 60000 } = {}) {
  if (process.platform !== "win32") throw new Error("desktop tools require Windows");
  const r = await runProcess("powershell.exe", [...(sta ? PS_ARGS_STA : PS_ARGS), script], {
    cwd: config.root,
    timeoutMs,
    maxBytes: 8 * 1024 * 1024,
    env,
  });
  if (r.timedOut) throw new Error("powershell timed out after " + timeoutMs + "ms");
  const out = (r.stdout || "").trim();
  if (r.exitCode !== 0) {
    throw new Error("powershell failed (" + r.exitCode + "): " + ((r.stderr || "").trim() || out).slice(0, 600));
  }
  return out;
}

function parseJson(out, fallback) {
  try { return JSON.parse(out); } catch { return fallback; }
}

const csEnv = () => ({ DSK_CS: Buffer.from(CS_SOURCE, "utf8").toString("base64") });
const b64 = (s) => Buffer.from(s, "utf8").toString("base64");

const shotBaselines = new Map();
function frameChanged(key, fp) {
  if (!fp) return true;
  const prev = shotBaselines.get(key);
  shotBaselines.set(key, fp);
  if (!prev || prev.length !== fp.length) return true;
  let diff = 0;
  for (let i = 0; i < fp.length; i++) if (Math.abs(fp[i] - prev[i]) > 12) diff++;
  return diff / fp.length > 0.002;
}
function decodeFp(b64) {
  try { return b64 ? [...Buffer.from(b64, "base64")] : null; } catch { return null; }
}

export function registerDesktopTools(registerTool, config, { text, failure }) {
  registerTool(
    "screen_info",
    {
      title: "Screen info",
      annotations: { title: "Screen info", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Virtual screen bounds, per-monitor layout and current cursor position. Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: {},
    },
    async () => {
      try {
        const out = await runPs(config, `
Add-Type -AssemblyName System.Windows.Forms
$vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
$cur = [System.Windows.Forms.Cursor]::Position
$screens = @([System.Windows.Forms.Screen]::AllScreens | ForEach-Object { @{ device = $_.DeviceName; primary = $_.Primary; x = $_.Bounds.X; y = $_.Bounds.Y; width = $_.Bounds.Width; height = $_.Bounds.Height } })
@{ virtual = @{ x = $vs.X; y = $vs.Y; width = $vs.Width; height = $vs.Height }; cursor = @{ x = $cur.X; y = $cur.Y }; screens = $screens } | ConvertTo-Json -Depth 4 -Compress
`);
        return text(parseJson(out, out));
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "screenshot",
    {
      title: "Take a screenshot",
      annotations: { title: "Take a screenshot", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      description:
        "Capture the screen (or one region) and return it as an image. Token-lean by default (maxWidth 1024, jpeg q55): prefer a region (x/y/width/height) or screenshot_window when you know the target area, and scale=0.5 for layout-only checks; raise maxWidth or use format png only when you must read tiny text. Coordinates are virtual-screen pixels; omit them for the full screen. Full-screen results report virtualWidth/virtualHeight and the image width/height — map image points to click coordinates by multiplying by virtualWidth/width. Region results also report regionX/regionY/regionWidth/regionHeight (the requested rectangle) alongside the image width/height — map with regionX + imageX * (regionWidth/width), regionY + imageY * (regionHeight/height). savePath overwrites that file if it exists. Destructive side effect: writes a temporary image file in the system temp folder and deletes it after use. Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: {
        x: z.number().int().optional(),
        y: z.number().int().optional(),
        width: z.number().int().min(1).max(16384).optional(),
        height: z.number().int().min(1).max(16384).optional(),
        maxWidth: z.number().int().min(16).max(7680).optional().describe("Downscale if wider than this (default 1024)"),
        scale: z.number().min(0.05).max(1).optional().describe("Shrink by this factor after capture, e.g. 0.5 halves both dimensions"),
        format: z.enum(["png", "jpeg"]).optional().describe("Image format (default jpeg; png only when pixel-exact)"),
        quality: z.number().int().min(1).max(100).optional().describe("JPEG quality (default 55)"),
        savePath: z.string().optional().describe("Also save the image to this file on the PC (for clients that cannot display images; read it back with read_file_base64)"),
        returnImage: z.boolean().optional().describe("Set false with savePath to skip the inline image and return only the metadata (default true)"),
        force: z.boolean().optional().describe("Bypass frame-diff skip: always return the image even if the screen looks unchanged since the last screenshot of the same target"),
        grid: z.boolean().optional().describe("Overlay a coordinate grid labeled in virtual-screen pixels (every 100 px, faint lines every 50 px) so click targets can be read off the image directly; use when about to click"),
      },
    },
    async ({ x, y, width, height, maxWidth, scale, format, quality, savePath, returnImage, force, grid }) => {
      try {
        const region = [x, y, width, height].filter((v) => v !== undefined).length;
        if (region !== 0 && region !== 4) throw new Error("region needs all of x, y, width and height");
        const fmt = format === "png" ? "png" : "jpeg";
        const outPath = join(tmpdir(), "dsk-shot-" + Date.now() + "-" + Math.floor(Math.random() * 1e9) + "." + fmt);
        const env = { DSK_OUT: outPath, DSK_MAXW: String(maxWidth ?? 1024), DSK_FMT: fmt, DSK_QUALITY: String(quality ?? 55) };
        if (scale) env.DSK_SCALE = String(scale);
        if (grid) env.DSK_GRID = "1";
        if (region === 4) { env.DSK_X = String(x); env.DSK_Y = String(y); env.DSK_W = String(width); env.DSK_H = String(height); }
        const out = await runPs(config, `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
$vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
$x = $vs.X; $y = $vs.Y; $w = $vs.Width; $h = $vs.Height
if ($env:DSK_W) {
  $x = [int]$env:DSK_X; $y = [int]$env:DSK_Y; $w = [int]$env:DSK_W; $h = [int]$env:DSK_H
  $isRegion = $true; $rx = $x; $ry = $y; $rw = $w; $rh = $h
}
$bmp = New-Object System.Drawing.Bitmap($w, $h)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($x, $y, 0, 0, $bmp.Size)
$g.Dispose()
$maxw = [int]$env:DSK_MAXW
if ($maxw -gt 0 -and $bmp.Width -gt $maxw) {
  $nh = [int]($bmp.Height * $maxw / $bmp.Width)
  $small = New-Object System.Drawing.Bitmap($maxw, $nh)
  $g2 = [System.Drawing.Graphics]::FromImage($small)
  $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g2.DrawImage($bmp, 0, 0, $maxw, $nh)
  $g2.Dispose(); $bmp.Dispose(); $bmp = $small
}
if ($env:DSK_SCALE) {
  $sf = [double]$env:DSK_SCALE
  if ($sf -gt 0 -and $sf -lt 1) {
    $nw = [Math]::Max(1, [int]($bmp.Width * $sf)); $nh = [Math]::Max(1, [int]($bmp.Height * $sf))
    $small = New-Object System.Drawing.Bitmap($nw, $nh)
    $g2 = [System.Drawing.Graphics]::FromImage($small)
    $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g2.DrawImage($bmp, 0, 0, $nw, $nh)
    $g2.Dispose(); $bmp.Dispose(); $bmp = $small
  }
}

if ($env:DSK_GRID) {
  $sx = $bmp.Width / $w; $sy = $bmp.Height / $h
  $g3 = [System.Drawing.Graphics]::FromImage($bmp)
  $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(160, 255, 0, 80), 1)
  $font = New-Object System.Drawing.Font("Consolas", 11)
  $brush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 255, 0, 80))
  $bg = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(170, 0, 0, 0))
  $pen50 = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(70, 255, 0, 80), 1)
  for ($vx = [Math]::Ceiling($x / 50) * 50; $vx -lt $x + $w; $vx += 50) {
    $ix = [int](($vx - $x) * $sx)
    if ($vx % 100 -ne 0) { $g3.DrawLine($pen50, $ix, 0, $ix, $bmp.Height); continue }
    $g3.DrawLine($pen, $ix, 0, $ix, $bmp.Height)
    $label = [string]$vx
    $sz = $g3.MeasureString($label, $font)
    $g3.FillRectangle($bg, $ix + 1, 1, $sz.Width, $sz.Height)
    $g3.DrawString($label, $font, $brush, $ix + 1, 1)
  }
  for ($vy = [Math]::Ceiling($y / 50) * 50; $vy -lt $y + $h; $vy += 50) {
    $iy = [int](($vy - $y) * $sy)
    if ($vy % 100 -ne 0) { $g3.DrawLine($pen50, 0, $iy, $bmp.Width, $iy); continue }
    $g3.DrawLine($pen, 0, $iy, $bmp.Width, $iy)
    $label = [string]$vy
    $sz = $g3.MeasureString($label, $font)
    $g3.FillRectangle($bg, 1, $iy + 1, $sz.Width, $sz.Height)
    $g3.DrawString($label, $font, $brush, 1, $iy + 1)
  }
  $g3.Dispose(); $pen.Dispose(); $pen50.Dispose(); $font.Dispose(); $brush.Dispose(); $bg.Dispose()
}
$fpBmp = New-Object System.Drawing.Bitmap(32, 18)
$fg = [System.Drawing.Graphics]::FromImage($fpBmp)
$fg.DrawImage($bmp, 0, 0, 32, 18); $fg.Dispose()
$fpBytes = New-Object byte[] 576
for ($fy = 0; $fy -lt 18; $fy++) { for ($fx = 0; $fx -lt 32; $fx++) { $c = $fpBmp.GetPixel($fx, $fy); $fpBytes[$fy * 32 + $fx] = [byte](($c.R + $c.G + $c.B) / 3) } }
$fpBmp.Dispose()
$fp = [Convert]::ToBase64String($fpBytes)
if ($env:DSK_FMT -eq 'jpeg') {
  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
  $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]([int]$env:DSK_QUALITY))
  $bmp.Save($env:DSK_OUT, $codec, $ep)
} else {
  $bmp.Save($env:DSK_OUT, [System.Drawing.Imaging.ImageFormat]::Png)
}
$info = @{ width = $bmp.Width; height = $bmp.Height; virtualWidth = $vs.Width; virtualHeight = $vs.Height; fp = $fp }
if ($isRegion) { $info['regionX'] = $rx; $info['regionY'] = $ry; $info['regionWidth'] = $rw; $info['regionHeight'] = $rh }
$bmp.Dispose()
Write-Output ($info | ConvertTo-Json -Compress)
`, env);
        const info = parseJson(out, {});
        const fp = decodeFp(info.fp); delete info.fp;
        const buf = await readFile(outPath);
        const shotKey = "shot:" + [x, y, width, height, maxWidth ?? 1024, scale ?? "", fmt, grid ? "grid" : ""].join(",");
        if (!force && !savePath && !frameChanged(shotKey, fp)) {
          await unlink(outPath).catch(() => {});
          return text(JSON.stringify({ unchanged: true, ...info, hint: "Screen unchanged since last screenshot of this target; pass force=true to get the image anyway" }));
        }
        if (force) frameChanged(shotKey, fp);
        await unlink(outPath).catch(() => {});
        let saved;
        if (savePath) {
          saved = toNativePath(savePath, config.root);
          await mkdir(dirname(saved), { recursive: true });
          await writeFile(saved, buf);
        }
        const meta = { type: "text", text: JSON.stringify({ ...info, bytes: buf.length, format: fmt, ...(saved ? { savedTo: displayPath(saved, config.root) } : {}) }) };
        if (saved && returnImage === false) return { content: [meta] };
        return {
          content: [
            { type: "image", data: buf.toString("base64"), mimeType: fmt === "jpeg" ? "image/jpeg" : "image/png" },
            meta,
          ],
        };
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "wait_screen_change",
    {
      title: "Wait for screen change",
      annotations: { title: "Wait for screen change", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Wait until the screen changes and then settles (stable for stableMs), or timeout. Use after a click/keypress instead of sleep+screenshot: returns changed/timeout so you only screenshot when something actually happened. Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: {
        timeoutMs: z.number().int().min(100).max(60000).optional().describe("Max wait (default 5000)"),
        stableMs: z.number().int().min(0).max(5000).optional().describe("Screen must stay stable this long after changing (default 300)"),
      },
    },
    async ({ timeoutMs, stableMs }) => {
      try {
        const deadline = Date.now() + (timeoutMs ?? 5000);
        const stable = stableMs ?? 300;
        const grabFp = async () => {
          const out = await runPs(config, `
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
$vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap($vs.Width, $vs.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($vs.X, $vs.Y, 0, 0, $bmp.Size); $g.Dispose()
$fpBmp = New-Object System.Drawing.Bitmap(32, 18)
$fg = [System.Drawing.Graphics]::FromImage($fpBmp)
$fg.DrawImage($bmp, 0, 0, 32, 18); $fg.Dispose(); $bmp.Dispose()
$fpBytes = New-Object byte[] 576
for ($fy = 0; $fy -lt 18; $fy++) { for ($fx = 0; $fx -lt 32; $fx++) { $c = $fpBmp.GetPixel($fx, $fy); $fpBytes[$fy * 32 + $fx] = [byte](($c.R + $c.G + $c.B) / 3) } }
$fpBmp.Dispose()
Write-Output ([Convert]::ToBase64String($fpBytes))
`);
          return decodeFp(out.trim());
        };
        const differs = (a, b) => {
          if (!a || !b || a.length !== b.length) return true;
          let d = 0;
          for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 12) d++;
          return d / a.length > 0.002;
        };
        const base = await grabFp();
        let changedAt = 0;
        let last = base;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 120));
          const cur = await grabFp();
          if (differs(base, cur)) {
            if (!changedAt) changedAt = Date.now();
            if (!differs(last, cur) && Date.now() - changedAt >= stable) {
              return text(JSON.stringify({ changed: true, waitedMs: Date.now() - (deadline - (timeoutMs ?? 5000)) }));
            }
          }
          last = cur;
        }
        return text(JSON.stringify({ changed: Boolean(changedAt), timeout: true, waitedMs: timeoutMs ?? 5000 }));
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "mouse_move",
    {
      title: "Move the mouse",
      annotations: { title: "Move the mouse", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Move the cursor to virtual-screen coordinates. smooth=true glides the cursor over ~180ms instead of teleporting. Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: { x: z.number().int(), y: z.number().int(), smooth: z.boolean().optional() },
    },
    async ({ x, y, smooth }) => {
      try {
        const out = await runPs(config, CS_PRELUDE + `
if ($env:DSK_SMOOTH -eq '1') { [Desk]::Glide([int]$env:DSK_X, [int]$env:DSK_Y, 180) } else { [Desk]::Move([int]$env:DSK_X, [int]$env:DSK_Y) }
Start-Sleep -Milliseconds 30
Write-Output ([Desk]::Cursor())
`, { ...csEnv(), DSK_X: String(x), DSK_Y: String(y), DSK_SMOOTH: smooth ? "1" : "0" });
        const [cx, cy] = out.split(",").map(Number);
        return text({ moved: true, cursor: { x: cx, y: cy } });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "mouse_click",
    {
      title: "Click the mouse",
      annotations: { title: "Click the mouse", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      description: "Click at the given coordinates, or at the current cursor position when omitted. action=down/up presses or releases only (for drags). Destructive: the input goes to whatever app is focused or under the cursor and can trigger any action there (send, delete, confirm). Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: {
        x: z.number().int().optional(),
        y: z.number().int().optional(),
        button: z.enum(["left", "right", "middle"]).optional().describe("Default left"),
        clicks: z.number().int().min(1).max(3).optional().describe("Default 1; 2 = double click"),
        action: z.enum(["down", "up"]).optional(),
      },
    },
    async ({ x, y, button, clicks, action }) => {
      try {
        const env = { ...csEnv(), DSK_BUTTON: button || "left", DSK_CLICKS: String(clicks || 1) };
        if (x !== undefined && y !== undefined) { env.DSK_X = String(x); env.DSK_Y = String(y); }
        if (action) env.DSK_ACTION = action;
        await runPs(config, CS_PRELUDE + `
if ($env:DSK_X) { [Desk]::Move([int]$env:DSK_X, [int]$env:DSK_Y); Start-Sleep -Milliseconds 30 }
$flags = switch ($env:DSK_BUTTON) { 'right' { @(0x0008, 0x0010) } 'middle' { @(0x0020, 0x0040) } default { @(0x0002, 0x0004) } }
if ($env:DSK_ACTION -eq 'down') { [Desk]::MouseFlags($flags[0], 0) }
elseif ($env:DSK_ACTION -eq 'up') { [Desk]::MouseFlags($flags[1], 0) }
else {
  $n = [int]$env:DSK_CLICKS
  for ($i = 0; $i -lt $n; $i++) { [Desk]::MouseFlags($flags[0], 0); Start-Sleep -Milliseconds 45; [Desk]::MouseFlags($flags[1], 0); Start-Sleep -Milliseconds 45 }
}
Write-Output 'ok'
`, env);
        return text({ clicked: true, button: button || "left", clicks: clicks || 1, action: action || "click" });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "mouse_drag",
    {
      title: "Drag the mouse",
      annotations: { title: "Drag the mouse", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      description: "Press the left button at the start point, move to the end point and release. Destructive: the input goes to whatever app is focused or under the cursor and can trigger any action there (send, delete, confirm). Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: {
        fromX: z.number().int(), fromY: z.number().int(),
        toX: z.number().int(), toY: z.number().int(),
      },
    },
    async ({ fromX, fromY, toX, toY }) => {
      try {
        await runPs(config, CS_PRELUDE + `
$x1 = [int]$env:DSK_X1; $y1 = [int]$env:DSK_Y1; $x2 = [int]$env:DSK_X2; $y2 = [int]$env:DSK_Y2
[Desk]::Move($x1, $y1); Start-Sleep -Milliseconds 40
[Desk]::MouseFlags(0x0002, 0); Start-Sleep -Milliseconds 60
$steps = 14
for ($i = 1; $i -le $steps; $i++) {
  [Desk]::Move([int]($x1 + ($x2 - $x1) * $i / $steps), [int]($y1 + ($y2 - $y1) * $i / $steps))
  Start-Sleep -Milliseconds 16
}
Start-Sleep -Milliseconds 40
[Desk]::MouseFlags(0x0004, 0)
Write-Output 'ok'
`, { ...csEnv(), DSK_X1: String(fromX), DSK_Y1: String(fromY), DSK_X2: String(toX), DSK_Y2: String(toY) });
        return text({ dragged: true, from: { x: fromX, y: fromY }, to: { x: toX, y: toY } });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "mouse_scroll",
    {
      title: "Scroll the mouse wheel",
      annotations: { title: "Scroll the mouse wheel", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description: "Scroll at the given coordinates (or current position). delta is in wheel units: 120 = one notch up, -120 = one notch down. Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: {
        delta: z.number().int().optional().describe("Wheel units: 120 = one notch up, -120 = one notch down"),
        notches: z.number().int().min(-100).max(100).optional().describe("Alternative to delta: whole notches, positive = up, negative = down (3 = three notches up)"),
        x: z.number().int().optional(),
        y: z.number().int().optional(),
      },
    },
    async ({ delta, notches, x, y }) => {
      try {
        if (delta === undefined && notches === undefined) throw new Error("give delta (wheel units, 120 per notch) or notches");
        if (notches !== undefined) delta = notches * 120;
        let note;
        if (delta !== 0 && Math.abs(delta) < 120) note = "delta " + delta + " is less than one notch (120) and most apps ignore it; did you mean notches: " + delta + " (delta " + delta * 120 + ")?";
        const env = { ...csEnv(), DSK_DELTA: String(delta) };
        if (x !== undefined && y !== undefined) { env.DSK_X = String(x); env.DSK_Y = String(y); }
        await runPs(config, CS_PRELUDE + `
if ($env:DSK_X) { [Desk]::Move([int]$env:DSK_X, [int]$env:DSK_Y); Start-Sleep -Milliseconds 30 }
[Desk]::MouseFlags(0x0800, [int]$env:DSK_DELTA)
Write-Output 'ok'
`, env);
        return text(note ? { scrolled: true, delta, warning: note } : { scrolled: true, delta });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "type_text",
    {
      title: "Type text",
      annotations: { title: "Type text", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      description: "Type text into the focused window using Unicode key events; works for any language. Newlines in the text are sent as line feeds. Destructive: the input goes to whatever app is focused or under the cursor and can trigger any action there (send, delete, confirm). Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: { text: z.string() },
    },
    async ({ text: value }) => {
      try {
        await runPs(config, CS_PRELUDE + `
$s = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:DSK_TEXT_B64))
[Desk]::TypeText($s)
Write-Output 'ok'
`, { ...csEnv(), DSK_TEXT_B64: b64(value) });
        return text({ typed: true, chars: value.length });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "key_press",
    {
      title: "Press keys",
      annotations: { title: "Press keys", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      description: "Press a key or a combination, e.g. \"enter\", \"ctrl+c\", \"ctrl+shift+esc\", \"alt+tab\", \"win+r\", \"f5\". Letters, digits and f1-f12 work as single keys. Destructive: the input goes to whatever app is focused or under the cursor and can trigger any action there (send, delete, confirm). Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: { keys: z.string() },
    },
    async ({ keys }) => {
      try {
        await runPs(config, CS_PRELUDE + "\n" + KEYMAP_PS + "\nWrite-Output 'ok'\n", { ...csEnv(), DSK_KEYS: keys });
        return text({ pressed: keys });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "list_windows",
    {
      title: "List windows",
      annotations: { title: "List windows", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "List visible top-level windows with their process id, process name, title and handle. Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: {},
    },
    async () => {
      try {
        const out = await runPs(config, `
$wins = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object { @{ pid = $_.Id; process = $_.ProcessName; title = $_.MainWindowTitle; handle = $_.MainWindowHandle.ToInt64() } })
Write-Output ($wins | ConvertTo-Json -Compress)
`);
        const parsed = parseJson(out, []);
        return text({ count: Array.isArray(parsed) ? parsed.length : 1, windows: parsed });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "focus_window",
    {
      title: "Focus a window",
      annotations: { title: "Focus a window", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Bring a window to the foreground. Find it by title substring, pid or handle (see list_windows). Changes which window has focus. Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: {
        title: z.string().optional(),
        pid: z.number().int().optional(),
        handle: z.number().int().optional(),
      },
    },
    async ({ title, pid, handle }) => {
      try {
        const env = { ...csEnv() };
        if (handle !== undefined) env.DSK_HANDLE = String(handle);
        else if (pid !== undefined) env.DSK_PID = String(pid);
        else if (title !== undefined) env.DSK_TITLE = title;
        else throw new Error("give title, pid or handle");
        const out = await runPs(config, CS_PRELUDE + `
$h = 0
if ($env:DSK_HANDLE) { $h = [long]$env:DSK_HANDLE }
elseif ($env:DSK_PID) { $h = (Get-Process -Id ([int]$env:DSK_PID) -ErrorAction Stop).MainWindowHandle.ToInt64() }
else {
  $p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like ("*" + $env:DSK_TITLE + "*") } | Select-Object -First 1
  if ($p) { $h = $p.MainWindowHandle.ToInt64() }
}
if (-not $h) { throw 'window not found' }
[Desk]::Focus($h)
Write-Output $h
`, env);
        return text({ focused: true, handle: Number(out) || out });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "open_app",
    {
      title: "Open an app, file or URL",
      annotations: { title: "Open an app, file or URL", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
      description: "Start a program, open a file with its default app, or open a URL in the default browser. args is one argument string, e.g. a file path. Destructive: can start any program with any arguments. Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: {
        target: z.string(),
        args: z.string().optional(),
      },
    },
    async ({ target, args }) => {
      try {
        const env = { DSK_TARGET: target };
        if (args) env.DSK_ARGS = args;
        const out = await runPs(config, `
if ($env:DSK_ARGS) { $p = Start-Process -FilePath $env:DSK_TARGET -ArgumentList $env:DSK_ARGS -PassThru -ErrorAction Stop }
else { $p = Start-Process -FilePath $env:DSK_TARGET -PassThru -ErrorAction Stop }
Write-Output (@{ pid = $p.Id } | ConvertTo-Json -Compress)
`, env);
        return text({ opened: target, ...parseJson(out, {}) });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "list_processes",
    {
      title: "List processes",
      annotations: { title: "List processes", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "List running processes sorted by CPU time, with memory use and window title when present. Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: {
        filter: z.string().optional().describe("Name substring filter"),
        limit: z.number().int().min(1).max(500).optional().describe("Default 40"),
      },
    },
    async ({ filter, limit }) => {
      try {
        const env = { DSK_LIMIT: String(limit || 40) };
        if (filter) env.DSK_FILTER = filter;
        const out = await runPs(config, `
$ps = Get-Process | Sort-Object -Property CPU -Descending
if ($env:DSK_FILTER) { $ps = $ps | Where-Object { $_.ProcessName -like ("*" + $env:DSK_FILTER + "*") } }
$rows = @($ps | Select-Object -First ([int]$env:DSK_LIMIT) | ForEach-Object { @{ pid = $_.Id; name = $_.ProcessName; cpu = $(if ($_.CPU) { [math]::Round($_.CPU, 1) } else { 0 }); memMB = [math]::Round($_.WorkingSet64 / 1MB, 1); title = $_.MainWindowTitle } })
Write-Output ($rows | ConvertTo-Json -Compress)
`, env);
        const parsed = parseJson(out, []);
        return text({ count: Array.isArray(parsed) ? parsed.length : 1, processes: parsed });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "kill_process",
    {
      title: "Kill a process",
      annotations: { title: "Kill a process", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: "Force-stop a process by pid or by exact process name. Unsaved work in that app is lost. Destructive. Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: {
        pid: z.number().int().optional(),
        name: z.string().optional(),
      },
    },
    async ({ pid, name }) => {
      try {
        const env = {};
        if (pid !== undefined) env.DSK_PID = String(pid);
        else if (name !== undefined) env.DSK_NAME = name;
        else throw new Error("give pid or name");
        await runPs(config, `
if ($env:DSK_PID) { Stop-Process -Id ([int]$env:DSK_PID) -Force -ErrorAction Stop }
else { Stop-Process -Name $env:DSK_NAME -Force -ErrorAction Stop }
Write-Output 'ok'
`, env);
        return text({ killed: true, pid: pid ?? null, name: name ?? null });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "clipboard_get",
    {
      title: "Read the clipboard",
      annotations: { title: "Read the clipboard", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Return the current clipboard text, if any. Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: {},
    },
    async () => {
      try {
        const out = await runPs(config, `
$t = Get-Clipboard -Raw -ErrorAction Stop
if ($null -eq $t) { $t = '' }
Write-Output $t
`, {}, { sta: true });
        return text({ text: out });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "clipboard_set",
    {
      title: "Write the clipboard",
      annotations: { title: "Write the clipboard", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: "Replace the clipboard contents with the given text. Destructive: the previous clipboard contents are lost. Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: { text: z.string() },
    },
    async ({ text: value }) => {
      try {
        await runPs(config, `
$s = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:DSK_TEXT_B64))
Set-Clipboard -Value $s -ErrorAction Stop
Write-Output 'ok'
`, { DSK_TEXT_B64: b64(value) }, { sta: true });
        return text({ set: true, chars: value.length });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "screenshot_window",
    {
      title: "Screenshot one window",
      annotations: { title: "Screenshot one window", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: "Bring a window to the front and capture its rectangle as an image — cheaper than a full-screen screenshot when you only need one window. Find the window by title substring (see list_windows). Defaults are token-lean (maxWidth 1024, jpeg q55); scale=0.75 shrinks further and usually stays legible. Changes which window has focus. Destructive side effect: writes a temporary image file in the system temp folder and deletes it after use. Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: {
        title: z.string(),
        maxWidth: z.number().int().min(16).max(7680).optional().describe("Downscale if wider than this (default 1024)"),
        scale: z.number().min(0.05).max(1).optional().describe("Shrink by this factor after capture, e.g. 0.5 halves both dimensions"),
        format: z.enum(["png", "jpeg"]).optional().describe("Image format (default jpeg; png only when pixel-exact)"),
        quality: z.number().int().min(1).max(100).optional().describe("JPEG quality (default 55)"),
      },
    },
    async ({ title, maxWidth, scale, format, quality }) => {
      try {
        const fmt = format === "png" ? "png" : "jpeg";
        const outPath = join(tmpdir(), "dsk-win-" + Date.now() + "-" + Math.floor(Math.random() * 1e9) + "." + fmt);
        const out = await runPs(config, CS_PRELUDE + `
$p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like ("*" + $env:DSK_TITLE + "*") } | Select-Object -First 1
if (-not $p) { throw "window not found: " + $env:DSK_TITLE }
$h = $p.MainWindowHandle.ToInt64()
[Desk]::Focus($h)
Start-Sleep -Milliseconds 300
$rect = [Desk]::Rect($h)
if (-not $rect) { throw "cannot read window rect" }
$rp = $rect -split ","
$x = [int]$rp[0]; $y = [int]$rp[1]; $w = [int]$rp[2]; $hh = [int]$rp[3]
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap($w, $hh)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($x, $y, 0, 0, $bmp.Size)
$g.Dispose()
$maxw = [int]$env:DSK_MAXW
if ($maxw -gt 0 -and $bmp.Width -gt $maxw) {
  $nh = [int]($bmp.Height * $maxw / $bmp.Width)
  $small = New-Object System.Drawing.Bitmap($maxw, $nh)
  $g2 = [System.Drawing.Graphics]::FromImage($small)
  $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g2.DrawImage($bmp, 0, 0, $maxw, $nh)
  $g2.Dispose(); $bmp.Dispose(); $bmp = $small
}
if ($env:DSK_SCALE) {
  $sf = [double]$env:DSK_SCALE
  if ($sf -gt 0 -and $sf -lt 1) {
    $nw = [Math]::Max(1, [int]($bmp.Width * $sf)); $nh = [Math]::Max(1, [int]($bmp.Height * $sf))
    $small = New-Object System.Drawing.Bitmap($nw, $nh)
    $g2 = [System.Drawing.Graphics]::FromImage($small)
    $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g2.DrawImage($bmp, 0, 0, $nw, $nh)
    $g2.Dispose(); $bmp.Dispose(); $bmp = $small
  }
}
if ($env:DSK_FMT -eq 'jpeg') {
  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
  $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)
  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]([int]$env:DSK_QUALITY))
  $bmp.Save($env:DSK_OUT, $codec, $ep)
} else {
  $bmp.Save($env:DSK_OUT, [System.Drawing.Imaging.ImageFormat]::Png)
}
$info = @{ title = $p.MainWindowTitle; handle = $h; x = $x; y = $y; width = $w; height = $hh; imageWidth = $bmp.Width; imageHeight = $bmp.Height }
$bmp.Dispose()
Write-Output ($info | ConvertTo-Json -Compress)
`, { ...csEnv(), DSK_TITLE: title, DSK_OUT: outPath, DSK_MAXW: String(maxWidth ?? 1024), DSK_FMT: fmt, DSK_QUALITY: String(quality ?? 55), ...(scale ? { DSK_SCALE: String(scale) } : {}) });
        const info = parseJson(out, {});
        const buf = await readFile(outPath);
        await unlink(outPath).catch(() => {});
        return {
          content: [
            { type: "image", data: buf.toString("base64"), mimeType: fmt === "jpeg" ? "image/jpeg" : "image/png" },
            { type: "text", text: JSON.stringify({ ...info, bytes: buf.length, format: fmt }) },
          ],
        };
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "find_on_screen",
    {
      title: "Find text on screen (OCR)",
      annotations: { title: "Find text on screen (OCR)", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: "OCR the whole screen with the built-in Windows OCR engine (the capture is upscaled first, which reads small text far better) and return matches for the given text: whole lines plus individual words, each with center coordinates. Coordinates are virtual-screen pixels, ready for mouse_click. Destructive side effect: writes a temporary image file in the system temp folder and deletes it after use. Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: { text: z.string() },
    },
    async ({ text: needle }) => {
      try {
        const outPath = join(tmpdir(), "dsk-ocr-" + Date.now() + "-" + Math.floor(Math.random() * 1e9) + ".png");
        const out = await runPs(config, `
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
$vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap($vs.Width, $vs.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($vs.X, $vs.Y, 0, 0, $bmp.Size)
$g.Dispose()
$scale = [Math]::Min(2.0, 2600.0 / [Math]::Max($vs.Width, $vs.Height))
if ($scale -gt 1.01) {
  $bmp2 = New-Object System.Drawing.Bitmap([int]($vs.Width * $scale), [int]($vs.Height * $scale))
  $g2 = [System.Drawing.Graphics]::FromImage($bmp2)
  $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g2.DrawImage($bmp, 0, 0, $bmp2.Width, $bmp2.Height)
  $g2.Dispose()
  $bmp.Dispose()
  $bmp = $bmp2
} else { $scale = 1.0 }
$bmp.Save($env:DSK_OUT, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType = WindowsRuntime]
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq "AsTask" -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*' })[0]
function AwaitOp($op, $type) { $task = $asTaskGeneric.MakeGenericMethod($type).Invoke($null, @($op)); $task.Wait(-1) | Out-Null; return $task.Result }
$file = AwaitOp ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:DSK_OUT)) ([Windows.Storage.StorageFile])
$stream = AwaitOp ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = AwaitOp ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = AwaitOp ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) { throw "Windows OCR is not available for the current language profile" }
$result = AwaitOp ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$needle = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:DSK_TEXT_B64))
$matches = @()
foreach ($line in $result.Lines) {
  if ($line.Text -like ("*" + $needle + "*") -and $line.Words.Count -gt 0) {
    $x1 = ($line.Words | ForEach-Object { $_.BoundingRect.X } | Measure-Object -Minimum).Minimum
    $y1 = ($line.Words | ForEach-Object { $_.BoundingRect.Y } | Measure-Object -Minimum).Minimum
    $x2 = ($line.Words | ForEach-Object { $_.BoundingRect.X + $_.BoundingRect.Width } | Measure-Object -Maximum).Maximum
    $y2 = ($line.Words | ForEach-Object { $_.BoundingRect.Y + $_.BoundingRect.Height } | Measure-Object -Maximum).Maximum
    $matches += @{ text = $line.Text; kind = "line"; x = [int](($x1 + $x2) / 2 / $scale) + $vs.X; y = [int](($y1 + $y2) / 2 / $scale) + $vs.Y; width = [int](($x2 - $x1) / $scale); height = [int](($y2 - $y1) / $scale) }
    foreach ($word in $line.Words) {
      if ($word.Text -like ("*" + $needle + "*") -or $needle -like ("*" + $word.Text + "*")) {
        $wr = $word.BoundingRect
        $matches += @{ text = $word.Text; kind = "word"; x = [int](($wr.X + $wr.Width / 2) / $scale) + $vs.X; y = [int](($wr.Y + $wr.Height / 2) / $scale) + $vs.Y; width = [int]($wr.Width / $scale); height = [int]($wr.Height / $scale) }
      }
    }
  }
}
Write-Output (@{ found = $matches.Count; matches = $matches } | ConvertTo-Json -Depth 4 -Compress)
`, { DSK_OUT: outPath, DSK_TEXT_B64: b64(needle) }, { timeoutMs: 90000 });
        await unlink(outPath).catch(() => {});
        return text(parseJson(out, out));
      } catch (e) { return failure(e); }
    },
  );


  registerTool(
    "find_color",
    {
      title: "Find a color on screen",
      annotations: { title: "Find a color on screen", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: "Capture the screen and find pixels of a given color (#RRGGBB) with a per-channel tolerance. Returns the first match points and the total number of matching pixels. Destructive side effect: writes a temporary image file in the system temp folder and deletes it after use. Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: {
        color: z.string().describe("#RRGGBB"),
        tolerance: z.number().int().min(0).max(255).optional().describe("Per-channel tolerance, default 12"),
        maxResults: z.number().int().min(1).max(200).optional().describe("Default 50"),
      },
    },
    async ({ color, tolerance, maxResults }) => {
      try {
        const m = /^#?([0-9a-fA-F]{6})$/.exec(String(color).trim());
        if (!m) throw new Error("color must be #RRGGBB");
        const rgb = parseInt(m[1], 16);
        const outPath = join(tmpdir(), "dsk-color-" + Date.now() + "-" + Math.floor(Math.random() * 1e9) + ".png");
        const out = await runPs(config, CS_PRELUDE + `
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
$vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap($vs.Width, $vs.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($vs.X, $vs.Y, 0, 0, $bmp.Size)
$g.Dispose()
$bmp.Save($env:DSK_OUT, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()

$res = [Desk]::FindColor($env:DSK_OUT, [int]$env:DSK_R, [int]$env:DSK_G, [int]$env:DSK_B, [int]$env:DSK_TOL, [int]$env:DSK_MAX)
$parts = $res -split '\\|'
$hits = @()
if ($parts[0]) { foreach ($h in ($parts[0] -split ';')) { $xy = $h -split ','; $hits += @{ x = [int]$xy[0] + $vs.X; y = [int]$xy[1] + $vs.Y } } }
Write-Output (@{ matches = $hits; totalMatches = [long]$parts[1] } | ConvertTo-Json -Depth 3 -Compress)
`, { ...csEnv(), DSK_OUT: outPath, DSK_R: String((rgb >> 16) & 255), DSK_G: String((rgb >> 8) & 255), DSK_B: String(rgb & 255), DSK_TOL: String(tolerance ?? 12), DSK_MAX: String(maxResults ?? 50) }, { timeoutMs: 90000 });
        await unlink(outPath).catch(() => {});
        return text(parseJson(out, out));
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "find_image",
    {
      title: "Find an image on screen",
      annotations: { title: "Find an image on screen", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      description: "Template matching: locate a small reference image (a PNG/JPG file on this PC, e.g. a cropped button icon) on the screen. Returns match centers with similarity scores (1 = identical). Destructive side effect: writes a temporary image file in the system temp folder and deletes it after use. Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: {
        image: z.string().describe("Absolute path of the reference image on this PC"),
        threshold: z.number().min(0.5).max(1).optional().describe("Minimum similarity, default 0.92"),
        maxResults: z.number().int().min(1).max(20).optional().describe("Default 5"),
      },
    },
    async ({ image, threshold, maxResults }) => {
      try {
        const outPath = join(tmpdir(), "dsk-img-" + Date.now() + "-" + Math.floor(Math.random() * 1e9) + ".png");
        const out = await runPs(config, CS_PRELUDE + `
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
$vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap($vs.Width, $vs.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($vs.X, $vs.Y, 0, 0, $bmp.Size)
$g.Dispose()
$bmp.Save($env:DSK_OUT, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()

$tplBmp = [System.Drawing.Bitmap]::new($env:DSK_TPL)
$tw = $tplBmp.Width; $th = $tplBmp.Height; $tplBmp.Dispose()
$res = [Desk]::FindImage($env:DSK_OUT, $env:DSK_TPL, [double]$env:DSK_TH, [int]$env:DSK_MAX)
$parts = $res -split '\\|'
$hits = @()
if ($parts[0]) { foreach ($h in ($parts[0] -split ';')) { $v = $h -split ','; $hits += @{ x = [int]$v[0] + [int]($tw / 2) + $vs.X; y = [int]$v[1] + [int]($th / 2) + $vs.Y; similarity = [double]$v[2] } } }
Write-Output (@{ matches = $hits; template = @{ width = $tw; height = $th } } | ConvertTo-Json -Depth 3 -Compress)
`, { ...csEnv(), DSK_OUT: outPath, DSK_TPL: image, DSK_TH: String(threshold ?? 0.92), DSK_MAX: String(maxResults ?? 5) }, { timeoutMs: 120000 });
        await unlink(outPath).catch(() => {});
        return text(parseJson(out, out));
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "window_control",
    {
      title: "Control a window",
      annotations: { title: "Control a window", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      description: "Minimize, maximize, restore, close or move/resize a window. Find it by title substring, pid or handle (see list_windows). For move, omitted geometry keeps the current value. Destructive: close can discard unsaved work in that window. Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: {
        title: z.string().optional(),
        pid: z.number().int().optional(),
        handle: z.number().int().optional(),
        action: z.enum(["minimize", "maximize", "restore", "close", "move"]),
        x: z.number().int().optional(),
        y: z.number().int().optional(),
        width: z.number().int().min(40).optional(),
        height: z.number().int().min(40).optional(),
      },
    },
    async ({ title, pid, handle, action, x, y, width, height }) => {
      try {
        const env = { ...csEnv(), DSK_ACTION: action };
        if (handle !== undefined) env.DSK_HANDLE = String(handle);
        else if (pid !== undefined) env.DSK_PID = String(pid);
        else if (title !== undefined) env.DSK_TITLE = title;
        else throw new Error("give title, pid or handle");
        if (x !== undefined) env.DSK_X = String(x);
        if (y !== undefined) env.DSK_Y = String(y);
        if (width !== undefined) env.DSK_W = String(width);
        if (height !== undefined) env.DSK_H = String(height);
        const out = await runPs(config, CS_PRELUDE + `
$h = 0
if ($env:DSK_HANDLE) { $h = [long]$env:DSK_HANDLE }
elseif ($env:DSK_PID) { $h = (Get-Process -Id ([int]$env:DSK_PID) -ErrorAction Stop).MainWindowHandle.ToInt64() }
else {
  $p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like ("*" + $env:DSK_TITLE + "*") } | Select-Object -First 1
  if ($p) { $h = $p.MainWindowHandle.ToInt64() }
}
if (-not $h) { throw "window not found" }
$hp = [IntPtr]$h
switch ($env:DSK_ACTION) {
  "minimize" { $null = [Desk]::ShowWindow($hp, 6) }
  "maximize" {
    if ([Desk]::IsIconic($hp)) { $null = [Desk]::ShowWindow($hp, 9); Start-Sleep -Milliseconds 120 }
    $null = [Desk]::ShowWindow($hp, 3)
    $null = [Desk]::SetForegroundWindow($hp)
    Start-Sleep -Milliseconds 200
    if (-not [Desk]::IsZoomed($hp)) {
      # Some apps (Chromium shells, snapped windows) ignore ShowWindow; ask via WM_SYSCOMMAND SC_MAXIMIZE.
      $null = [Desk]::PostMessage($hp, 0x0112, [IntPtr]0xF030, [IntPtr]::Zero)
      Start-Sleep -Milliseconds 250
    }
  }
  "restore" { $null = [Desk]::ShowWindow($hp, 9); $null = [Desk]::SetForegroundWindow($hp) }
  "close" { $null = [Desk]::PostMessage($hp, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }
  "move" {
    $r = [Desk]::Rect($h) -split ","
    if ($r.Count -lt 4) { throw "cannot read window rect" }
    $nx = [int]$r[0]; $ny = [int]$r[1]; $nw = [int]$r[2]; $nh = [int]$r[3]
    if ($env:DSK_X) { $nx = [int]$env:DSK_X }
    if ($env:DSK_Y) { $ny = [int]$env:DSK_Y }
    if ($env:DSK_W) { $nw = [int]$env:DSK_W }
    if ($env:DSK_H) { $nh = [int]$env:DSK_H }
    $null = [Desk]::ShowWindow($hp, 9)
    $null = [Desk]::SetWindowPos($hp, [IntPtr]::Zero, $nx, $ny, $nw, $nh, 0x0004)
  }
}
Start-Sleep -Milliseconds 150
$res = @{ action = $env:DSK_ACTION; handle = $h; rect = [Desk]::Rect($h) }
if ($env:DSK_ACTION -ne "close") { $res['maximized'] = [Desk]::IsZoomed($hp); $res['minimized'] = [Desk]::IsIconic($hp) }
if ($env:DSK_ACTION -eq "maximize" -and -not $res['maximized']) { $res['warning'] = "window did not report maximized; try focus_window then key_press win+up" }
Write-Output ($res | ConvertTo-Json -Compress)
`, env);
        return text(parseJson(out, out));
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "notify",
    {
      title: "Show a notification",
      annotations: { title: "Show a notification", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description: "Pop a Windows toast notification with the given title and message (falls back to a tray balloon tip). Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: { title: z.string(), message: z.string() },
    },
    async ({ title, message }) => {
      try {
        await runPs(config, `
$ErrorActionPreference = "Stop"
$title = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:DSK_T_B64))
$msg = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:DSK_M_B64))
try {
  $null = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
  $null = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType = WindowsRuntime]
  $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
  $xml.LoadXml("<toast><visual><binding template=" + [char]34 + "ToastGeneric" + [char]34 + "><text>" + [Security.SecurityElement]::Escape($title) + "</text><text>" + [Security.SecurityElement]::Escape($msg) + "</text></binding></visual></toast>")
  $toast = New-Object Windows.UI.Notifications.ToastNotification $xml
  $appId = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe"
  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)
} catch {
  Add-Type -AssemblyName System.Windows.Forms
  $ni = New-Object System.Windows.Forms.NotifyIcon
  $ni.Icon = [System.Drawing.SystemIcons]::Information
  $ni.Visible = $true
  $ni.ShowBalloonTip(5000, $title, $msg, [System.Windows.Forms.ToolTipIcon]::Info)
  Start-Sleep -Seconds 6
  $ni.Dispose()
}
Write-Output "ok"
`, { DSK_T_B64: b64(title), DSK_M_B64: b64(message) }, { sta: true, timeoutMs: 30000 });
        return text({ notified: true, title });
      } catch (e) { return failure(e); }
    },
  );

  registerTool(
    "wait",
    {
      title: "Wait",
      annotations: { title: "Wait", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Pause for the given number of milliseconds (max 60000) before returning. Handy between UI actions.",
      inputSchema: { ms: z.number().int().min(0).max(60000) },
    },
    async ({ ms }) => {
      const started = Date.now();
      await new Promise((resolveWait) => setTimeout(resolveWait, ms));
      return text({ waited: Date.now() - started });
    },
  );

  registerTool(
    "ui_tree",
    {
      title: "Read the UI tree (Snapshot)",
      annotations: { title: "Read the UI tree (Snapshot)", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description: "Return the Windows accessibility (UIA) tree of a window as compact text: control type, name, center coordinates (ready for mouse_click), size and state for every element. Much cheaper and more precise than screenshots for finding UI elements. Omit the window selector to use the foreground window. Runs through the gateway's PowerShell helper process (powershell.exe) on this PC.",
      inputSchema: {
        title: z.string().optional(),
        pid: z.number().int().optional(),
        handle: z.number().int().optional(),
        maxDepth: z.number().int().min(1).max(12).optional().describe("Default 6"),
        maxElements: z.number().int().min(10).max(2000).optional().describe("Default 500"),
      },
    },
    async ({ title, pid, handle, maxDepth, maxElements }) => {
      try {
        const env = { DSK_MAXDEPTH: String(maxDepth ?? 6), DSK_MAXEL: String(maxElements ?? 500) };
        if (handle !== undefined) env.DSK_HANDLE = String(handle);
        else if (pid !== undefined) env.DSK_PID = String(pid);
        else if (title !== undefined) env.DSK_TITLE = title;
        const out = await runPs(config, `
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$root = $null
$rootName = ""
if ($env:DSK_HANDLE -or $env:DSK_PID -or $env:DSK_TITLE) {
  $h = 0
  if ($env:DSK_HANDLE) { $h = [long]$env:DSK_HANDLE }
  elseif ($env:DSK_PID) { $h = (Get-Process -Id ([int]$env:DSK_PID) -ErrorAction Stop).MainWindowHandle.ToInt64() }
  else {
    $p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like ("*" + $env:DSK_TITLE + "*") } | Select-Object -First 1
    if ($p) { $h = $p.MainWindowHandle.ToInt64(); $rootName = $p.MainWindowTitle }
  }
  if (-not $h) { throw "window not found" }
  $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$h)
} else {
  Add-Type -TypeDefinition "using System; using System.Runtime.InteropServices; public static class Fg { [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow(); }"
  $fh = [Fg]::GetForegroundWindow()
  if ($fh -ne [IntPtr]::Zero) { $root = [System.Windows.Automation.AutomationElement]::FromHandle($fh); $rootName = $root.Current.Name }
  else { $root = [System.Windows.Automation.AutomationElement]::RootElement; $rootName = "Desktop" }
}
$maxDepth = [int]$env:DSK_MAXDEPTH
$maxEl = [int]$env:DSK_MAXEL
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$script:count = 0
$script:truncated = $false
$lines = New-Object System.Collections.Generic.List[string]
function Walk($el, $depth) {
  if ($script:count -ge $maxEl) { $script:truncated = $true; return }
  if ($null -eq $el) { return }
  $script:count += 1
  try {
    $c = $el.Current
    $r = $c.BoundingRectangle
    $name = ("" + $c.Name) -replace "[\\r\\n]+", " "
    if ($name.Length -gt 80) { $name = $name.Substring(0, 80) }
    $type = $c.ControlType.ProgrammaticName -replace "^ControlType\\.", ""
    $line = ("  " * $depth) + "[" + $type + "] " + [char]34 + $name + [char]34
    if ($r.Width -gt 0 -and $r.Height -gt 0) { $line += " @(" + [int]($r.X + $r.Width / 2) + "," + [int]($r.Y + $r.Height / 2) + ") " + [int]$r.Width + "x" + [int]$r.Height }
    if ($c.IsOffscreen) { $line += " (offscreen)" }
    if (-not $c.IsEnabled) { $line += " (disabled)" }
    if ($c.IsPassword) { $line += " (password)" }
    if ($c.AutomationId) { $line += " #" + $c.AutomationId }
    $lines.Add($line)
  } catch {}
  if ($depth -ge $maxDepth) { return }
  $child = $walker.GetFirstChild($el)
  while ($null -ne $child) {
    Walk $child ($depth + 1)
    if ($script:truncated) { return }
    $child = $walker.GetNextSibling($child)
  }
}
Walk $root 0
$header = "window: " + $rootName + " | elements: " + $script:count + $(if ($script:truncated) { " (truncated)" } else { "" })
Write-Output $header
Write-Output ($lines -join [Environment]::NewLine)
`, env, { timeoutMs: 45000 });
        return text(out);
      } catch (e) { return failure(e); }
    },
  );
}