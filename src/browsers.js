import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { execFileSync } from "node:child_process";

const PF = process.env.ProgramFiles || "C:\\Program Files";
const PF86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
// Some hosts activate the plugin without the per-user folders in the
// environment; fall back to the conventional locations so profile paths stay
// absolute instead of collapsing to a drive-less relative path.
const HOME_DIR = process.env.USERPROFILE || (process.env.HOMEDRIVE || "") + (process.env.HOMEPATH || "") || homedir();
const LA = process.env.LOCALAPPDATA || join(HOME_DIR, "AppData", "Local");
const RA = process.env.APPDATA || join(HOME_DIR, "AppData", "Roaming");

// Chromium-family browsers the gateway can drive over CDP, in preference
// order. exePaths are the standard install layouts probed first (fast);
// displayPattern matches the program's uninstall-registry DisplayName and
// powers the registry fallback for custom install locations (any drive),
// so no full-disk search is ever needed. userDataDir is the browser's real
// user-data folder, opened directly so the agent shares the user's logins;
// null when the install does not follow the standard Chromium layout.
export const BROWSERS = [
  {
    id: "edge", name: "Microsoft Edge", exeName: "msedge.exe", displayPattern: "^Microsoft Edge$",
    exePaths: [join(PF86, "Microsoft\\Edge\\Application\\msedge.exe"), join(PF, "Microsoft\\Edge\\Application\\msedge.exe"), join(LA, "Microsoft\\Edge\\Application\\msedge.exe")],
    userDataDir: join(LA, "Microsoft\\Edge\\User Data"),
  },
  {
    id: "chrome", name: "Google Chrome", exeName: "chrome.exe", displayPattern: "^Google Chrome$",
    exePaths: [join(PF, "Google\\Chrome\\Application\\chrome.exe"), join(PF86, "Google\\Chrome\\Application\\chrome.exe"), join(LA, "Google\\Chrome\\Application\\chrome.exe")],
    userDataDir: join(LA, "Google\\Chrome\\User Data"),
  },
  {
    id: "brave", name: "Brave", exeName: "brave.exe", displayPattern: "^Brave$",
    exePaths: [join(PF, "BraveSoftware\\Brave-Browser\\Application\\brave.exe"), join(PF86, "BraveSoftware\\Brave-Browser\\Application\\brave.exe"), join(LA, "BraveSoftware\\Brave-Browser\\Application\\brave.exe")],
    userDataDir: join(LA, "BraveSoftware\\Brave-Browser\\User Data"),
  },
  {
    id: "vivaldi", name: "Vivaldi", exeName: "vivaldi.exe", displayPattern: "^Vivaldi$",
    exePaths: [join(LA, "Vivaldi\\Application\\vivaldi.exe"), join(PF, "Vivaldi\\Application\\vivaldi.exe"), join(PF86, "Vivaldi\\Application\\vivaldi.exe")],
    userDataDir: join(LA, "Vivaldi\\User Data"),
  },
  {
    id: "opera", name: "Opera", exeName: "opera.exe", displayPattern: "^Opera( Stable)?$",
    exePaths: [join(LA, "Programs\\Opera\\opera.exe"), join(PF, "Opera\\opera.exe"), join(PF86, "Opera\\opera.exe")],
    userDataDir: join(RA, "Opera Software\\Opera Stable"),
  },
  {
    id: "opera-gx", name: "Opera GX", exeName: "opera.exe", displayPattern: "^Opera GX",
    exePaths: [join(LA, "Programs\\Opera GX\\opera.exe"), join(PF, "Opera GX\\opera.exe")],
    userDataDir: join(RA, "Opera Software\\Opera GX Stable"),
  },
  {
    id: "chrome-beta", name: "Chrome Beta", exeName: "chrome.exe", displayPattern: "^Google Chrome Beta$",
    exePaths: [join(PF, "Google\\Chrome Beta\\Application\\chrome.exe"), join(PF86, "Google\\Chrome Beta\\Application\\chrome.exe"), join(LA, "Google\\Chrome Beta\\Application\\chrome.exe")],
    userDataDir: join(LA, "Google\\Chrome Beta\\User Data"),
  },
  {
    id: "chrome-canary", name: "Chrome Canary", exeName: "chrome.exe", displayPattern: "^Google Chrome Canary$",
    exePaths: [join(LA, "Google\\Chrome SxS\\Application\\chrome.exe"), join(PF, "Google\\Chrome SxS\\Application\\chrome.exe")],
    userDataDir: join(LA, "Google\\Chrome SxS\\User Data"),
  },
  {
    id: "360x", name: "360极速浏览器X", exeName: "360ChromeX.exe", displayPattern: "360极速浏览器X",
    exePaths: [join(LA, "360ChromeX\\Chrome\\Application\\360ChromeX.exe"), join(PF86, "360\\360ChromeX\\Chrome\\Application\\360ChromeX.exe")],
    userDataDir: join(LA, "360ChromeX\\Chrome\\User Data"),
  },
  {
    id: "360", name: "360极速浏览器", exeName: "360chrome.exe", displayPattern: "360极速浏览器(?!X)",
    exePaths: [join(LA, "360Chrome\\Chrome\\Application\\360chrome.exe"), join(PF86, "360\\360Chrome\\Chrome\\Application\\360chrome.exe")],
    userDataDir: join(LA, "360Chrome\\Chrome\\User Data"),
  },
  {
    id: "qq", name: "QQ浏览器", exeName: "QQBrowser.exe", displayPattern: "QQ浏览器",
    exePaths: [join(PF86, "Tencent\\QQBrowser\\QQBrowser.exe"), join(PF, "Tencent\\QQBrowser\\QQBrowser.exe"), join(LA, "Tencent\\QQBrowser\\QQBrowser.exe")],
    userDataDir: join(LA, "Tencent\\QQBrowser\\User Data"),
  },
];

export const BROWSER_IDS = BROWSERS.map((b) => b.id);

// --- Registry fallback -------------------------------------------------------
// One PowerShell pass over the uninstall hives and App Paths, cached for
// the life of the process. Only runs when a standard-path probe missed, so
// the common case never pays for it. Returns { apps, appPaths } where apps
// are uninstall entries {name, icon, uninst} and appPaths maps a lowercase
// exe file name to its registered full path.
let regCache = null;
function registryScan() {
  if (regCache) return regCache;
  regCache = { apps: [], appPaths: {} };
  const ps = [
    "$ProgressPreference='SilentlyContinue'",
    "[Console]::OutputEncoding = [Text.Encoding]::UTF8",
    "$keys = @('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*')",
    "$apps = @(Get-ItemProperty $keys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName } | ForEach-Object { [pscustomobject]@{ name = $_.DisplayName; icon = $_.DisplayIcon; uninst = $_.UninstallString } })",
    "$ap = @{}",
    "foreach ($hive in @('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths')) { Get-ChildItem $hive -ErrorAction SilentlyContinue | ForEach-Object { $v = (Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).'(default)'; if ($v) { $ap[$_.PSChildName.ToLower()] = $v } } }",
    "[pscustomobject]@{ apps = $apps; appPaths = $ap } | ConvertTo-Json -Compress -Depth 3",
  ].join("\n");
  try {
    const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
      timeout: 12000, windowsHide: true, encoding: "utf8", maxBuffer: 8 * 1024 * 1024,
    });
    const data = JSON.parse(out.replace(/^\uFEFF/, ""));
    if (data && (Array.isArray(data.apps) || data.appPaths)) {
      regCache = { apps: data.apps || [], appPaths: data.appPaths || {} };
    }
  } catch { /* registry unavailable: standard paths only */ }
  return regCache;
}

function cleanRegPath(p) {
  if (!p || typeof p !== "string") return null;
  let s = p.trim().replace(/^"+|"+$/g, "");
  s = s.replace(/,\s*-?\d+\s*$/, ""); // icon index suffix, e.g. "app.ico,0"
  return s || null;
}

function exeFromRegistry(browser, scan) {
  // App Paths: an exact registration for this exe file name.
  const ap = scan.appPaths[browser.exeName.toLowerCase()];
  // App Paths is keyed by exe name only; for shared names (chrome.exe is
  // also Chrome Beta/Canary) only accept it for the plain "chrome" entry.
  if (ap && existsSync(ap) && (browser.exeName !== "chrome.exe" || browser.id === "chrome")) return ap;
  let re = null;
  try { re = new RegExp(browser.displayPattern); } catch { /* no pattern */ }
  if (!re) return null;
  for (const app of scan.apps) {
    if (!app.name || !re.test(app.name)) continue;
    const candidates = [];
    const icon = cleanRegPath(app.icon);
    if (icon) {
      if (icon.toLowerCase().endsWith(".exe")) candidates.push(icon);
      candidates.push(join(dirname(icon), browser.exeName));
    }
    const un = cleanRegPath(app.uninst);
    if (un) candidates.push(join(dirname(un), browser.exeName));
    const hit = candidates.find((p) => existsSync(p));
    if (hit) return hit;
  }
  return null;
}

/** Browsers actually installed on this PC, in preference order. */
export function detectBrowsers() {
  const byId = new Map();
  const misses = [];
  for (const b of BROWSERS) {
    const exe = b.exePaths.find((p) => p && existsSync(p));
    if (exe) byId.set(b.id, exe);
    else misses.push(b);
  }
  if (misses.length) {
    const scan = registryScan();
    for (const b of misses) {
      const exe = exeFromRegistry(b, scan);
      if (exe) byId.set(b.id, exe);
    }
  }
  return BROWSERS.filter((b) => byId.has(b.id)).map((b) => ({ id: b.id, name: b.name, exe: byId.get(b.id) }));
}
