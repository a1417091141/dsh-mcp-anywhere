// Cursor control indicator: while an agent drives the mouse/keyboard, a
// click-through overlay ring + name tag follows the cursor so the person at
// the machine can see WHO is controlling it. The gateway only writes a small
// JSON ping file; a PowerShell/WPF helper (spawned lazily, self-expiring)
// renders the overlay and follows the real cursor position itself, so no
// coordinates cross the boundary and DPI scaling stays the helper's problem.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const PALETTE = ["#E83E8C", "#2F7CF6", "#F59E0B", "#10B981", "#8B5CF6", "#EF4444", "#06B6D4", "#F97316"];

export function colorForLabel(label) {
  let h = 0;
  for (const ch of String(label || "")) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

const HELPER_PS = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class CursorWin32 {
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr h, int i, int v);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
  public struct POINT { public int X; public int Y; }
}
"@
try { [CursorWin32]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null } catch {}
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase

$pingFile = $env:DSH_CURSOR_PING_FILE
if (-not $pingFile) { exit 0 }

$win = New-Object System.Windows.Window
$win.WindowStyle = 'None'
$win.AllowsTransparency = $true
$win.Background = [System.Windows.Media.Brushes]::Transparent
$win.Topmost = $true
$win.ShowInTaskbar = $false
$win.Width = 300
$win.Height = 100
$win.IsHitTestVisible = $false
$win.Opacity = 0

$canvas = New-Object System.Windows.Controls.Canvas

$ripple = New-Object System.Windows.Shapes.Ellipse
$ripple.StrokeThickness = 2.5
$canvas.Children.Add($ripple) | Out-Null

$ring = New-Object System.Windows.Shapes.Ellipse
$ring.Width = 44; $ring.Height = 44
$ring.StrokeThickness = 3
[System.Windows.Controls.Canvas]::SetLeft($ring, 28)
[System.Windows.Controls.Canvas]::SetTop($ring, 28)
$canvas.Children.Add($ring) | Out-Null

$label = New-Object System.Windows.Controls.Border
$label.Background = New-Object System.Windows.Media.SolidColorBrush([System.Windows.Media.Color]::FromArgb(0xE6,0x1B,0x1B,0x2A))
$label.CornerRadius = 8
$label.Padding = '8,3,8,3'
$text = New-Object System.Windows.Controls.TextBlock
$text.Foreground = [System.Windows.Media.Brushes]::White
$text.FontSize = 13
$text.FontFamily = New-Object System.Windows.Media.FontFamily('Microsoft YaHei UI')
$label.Child = $text
[System.Windows.Controls.Canvas]::SetLeft($label, 66)
[System.Windows.Controls.Canvas]::SetTop($label, 58)
$canvas.Children.Add($label) | Out-Null

$win.Content = $canvas
$win.Show()
$hwnd = (New-Object System.Windows.Interop.WindowInteropHelper($win)).Handle
$ex = [CursorWin32]::GetWindowLong($hwnd, -20)
[CursorWin32]::SetWindowLong($hwnd, -20, $ex -bor 0x20 -bor 0x80000 -bor 0x08000000) | Out-Null

$script:lastPingAt = [DateTime]::MinValue
$script:lastSeenWrite = [DateTime]::MinValue
$script:rippleStart = $null
$script:startedAt = Get-Date

function Apply-Ping($ping) {
  $color = [System.Windows.Media.ColorConverter]::ConvertFromString($ping.color)
  $brush = New-Object System.Windows.Media.SolidColorBrush($color)
  $ring.Stroke = $brush
  $fill = [System.Windows.Media.Color]::FromArgb(0x22, $color.R, $color.G, $color.B)
  $ring.Fill = New-Object System.Windows.Media.SolidColorBrush($fill)
  $ripple.Stroke = $brush
  $verb = switch ($ping.action) {
    'click' { '正在点击' }
    'type'  { '正在输入' }
    'key'   { '正在按键' }
    'scroll' { '正在滚动' }
    'drag'  { '正在拖动' }
    default { '正在控制' }
  }
  $text.Text = $ping.label + ' ' + $verb
  if ($ping.action -eq 'click') { $script:rippleStart = Get-Date }
}

$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(16)
$timer.Add_Tick({
  $now = Get-Date
  # Self-expire so a dead gateway never leaves an orphan overlay behind.
  if (($now - $script:startedAt).TotalMinutes -gt 30 -and ($now - $script:lastPingAt).TotalMinutes -gt 5) {
    $timer.Stop(); $win.Close(); return
  }
  try {
    $item = Get-Item $pingFile -ErrorAction Stop
    if ($item.LastWriteTime -gt $script:lastSeenWrite) {
      $script:lastSeenWrite = $item.LastWriteTime
      $ping = [IO.File]::ReadAllText($pingFile, [Text.Encoding]::UTF8) | ConvertFrom-Json
      $script:lastPingAt = $now
      Apply-Ping $ping
    }
  } catch {}
  $idleMs = ($now - $script:lastPingAt).TotalMilliseconds
  $target = if ($idleMs -lt 2500) { 1.0 } else { 0.0 }
  if ($win.Opacity -lt $target) { $win.Opacity = [Math]::Min($target, $win.Opacity + 0.12) }
  elseif ($win.Opacity -gt $target) { $win.Opacity = [Math]::Max($target, $win.Opacity - 0.06) }
  if ($win.Opacity -gt 0) {
    $p = New-Object CursorWin32+POINT
    [CursorWin32]::GetCursorPos([ref]$p) | Out-Null
    $win.Left = $p.X - 50
    $win.Top = $p.Y - 50
  }
  if ($script:rippleStart) {
    $t = ($now - $script:rippleStart).TotalMilliseconds / 420.0
    if ($t -ge 1) {
      $script:rippleStart = $null
      $ripple.Opacity = 0
    } else {
      $size = 44 + 52 * $t
      $ripple.Width = $size; $ripple.Height = $size
      [System.Windows.Controls.Canvas]::SetLeft($ripple, 50 - $size / 2)
      [System.Windows.Controls.Canvas]::SetTop($ripple, 50 - $size / 2)
      $ripple.Opacity = 0.85 * (1 - $t)
    }
  }
})
$timer.Start()
[System.Windows.Threading.Dispatcher]::Run()
`;

let helper = null;
let helperStartedAt = 0;
let exitHooked = false;

function ensureHelper(config) {
  if (helper && helper.exitCode === null) return true;
  const now = Date.now();
  if (now - helperStartedAt < 3000) return false; // spawn throttle after a crash
  helperStartedAt = now;
  try {
    const scriptPath = join(config.stateDir, "cursor-indicator.ps1");
    const pingPath = join(config.stateDir, "cursor-indicator.json");
    // BOM matters: Windows PowerShell 5.1 reads BOM-less scripts as ANSI,
    // which would garble the Chinese verbs in the helper.
    writeFileSync(scriptPath, "\uFEFF" + HELPER_PS, "utf8");
    helper = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", scriptPath], {
      detached: false,
      stdio: "ignore",
      windowsHide: true,
      env: { ...process.env, DSH_CURSOR_PING_FILE: pingPath },
    });
    helper.on("error", () => { helper = null; });
    helper.on("exit", () => { helper = null; });
    if (!exitHooked) {
      exitHooked = true;
      process.on("exit", () => { try { helper?.kill(); } catch {} });
    }
    return true;
  } catch {
    helper = null;
    return false;
  }
}

/**
 * Ping the overlay for one input action. Fire-and-forget: any failure here
 * must never affect the tool call that triggered it.
 */
export function showCursorIndicator(config, { label, action } = {}) {
  try {
    if (process.platform !== "win32") return;
    if (config.cursorIndicator === false) return;
    const name = String(label || "智能体").slice(0, 40);
    const pingPath = join(config.stateDir, "cursor-indicator.json");
    writeFileSync(pingPath, JSON.stringify({ label: name, color: colorForLabel(name), action: action || "move", at: Date.now() }), "utf8");
    ensureHelper(config);
  } catch {}
}
