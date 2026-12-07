import { existsSync } from "node:fs";
import { join } from "node:path";

const PF = process.env.ProgramFiles || "C:\\Program Files";
const PF86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
const LA = process.env.LOCALAPPDATA || "";
const RA = process.env.APPDATA || "";

// Chromium-family browsers the gateway can drive over CDP, in preference
// order. exePaths are probed in order; userDataDir powers the daily-profile
// clone (null when the layout is not the standard Chromium one).
export const BROWSERS = [
  {
    id: "edge", name: "Microsoft Edge", exeName: "msedge.exe",
    exePaths: [join(PF86, "Microsoft\\Edge\\Application\\msedge.exe"), join(PF, "Microsoft\\Edge\\Application\\msedge.exe"), join(LA, "Microsoft\\Edge\\Application\\msedge.exe")],
    userDataDir: join(LA, "Microsoft\\Edge\\User Data"),
  },
  {
    id: "chrome", name: "Google Chrome", exeName: "chrome.exe",
    exePaths: [join(PF, "Google\\Chrome\\Application\\chrome.exe"), join(PF86, "Google\\Chrome\\Application\\chrome.exe"), join(LA, "Google\\Chrome\\Application\\chrome.exe")],
    userDataDir: join(LA, "Google\\Chrome\\User Data"),
  },
  {
    id: "brave", name: "Brave", exeName: "brave.exe",
    exePaths: [join(PF, "BraveSoftware\\Brave-Browser\\Application\\brave.exe"), join(PF86, "BraveSoftware\\Brave-Browser\\Application\\brave.exe"), join(LA, "BraveSoftware\\Brave-Browser\\Application\\brave.exe")],
    userDataDir: join(LA, "BraveSoftware\\Brave-Browser\\User Data"),
  },
  {
    id: "vivaldi", name: "Vivaldi", exeName: "vivaldi.exe",
    exePaths: [join(LA, "Vivaldi\\Application\\vivaldi.exe"), join(PF, "Vivaldi\\Application\\vivaldi.exe"), join(PF86, "Vivaldi\\Application\\vivaldi.exe")],
    userDataDir: join(LA, "Vivaldi\\User Data"),
  },
  {
    id: "opera", name: "Opera", exeName: "opera.exe",
    exePaths: [join(LA, "Programs\\Opera\\opera.exe"), join(PF, "Opera\\opera.exe"), join(PF86, "Opera\\opera.exe")],
    userDataDir: join(RA, "Opera Software\\Opera Stable"),
  },
  {
    id: "opera-gx", name: "Opera GX", exeName: "opera.exe",
    exePaths: [join(LA, "Programs\\Opera GX\\opera.exe"), join(PF, "Opera GX\\opera.exe")],
    userDataDir: join(RA, "Opera Software\\Opera GX Stable"),
  },
  {
    id: "chrome-beta", name: "Chrome Beta", exeName: "chrome.exe",
    exePaths: [join(PF, "Google\\Chrome Beta\\Application\\chrome.exe"), join(PF86, "Google\\Chrome Beta\\Application\\chrome.exe"), join(LA, "Google\\Chrome Beta\\Application\\chrome.exe")],
    userDataDir: join(LA, "Google\\Chrome Beta\\User Data"),
  },
  {
    id: "chrome-canary", name: "Chrome Canary", exeName: "chrome.exe",
    exePaths: [join(LA, "Google\\Chrome SxS\\Application\\chrome.exe"), join(PF, "Google\\Chrome SxS\\Application\\chrome.exe")],
    userDataDir: join(LA, "Google\\Chrome SxS\\User Data"),
  },
  {
    id: "360x", name: "360极速浏览器X", exeName: "360ChromeX.exe",
    exePaths: [join(LA, "360ChromeX\\Chrome\\Application\\360ChromeX.exe"), join(PF86, "360\\360ChromeX\\Chrome\\Application\\360ChromeX.exe")],
    userDataDir: null,
  },
  {
    id: "360", name: "360极速浏览器", exeName: "360chrome.exe",
    exePaths: [join(LA, "360Chrome\\Chrome\\Application\\360chrome.exe"), join(PF86, "360\\360Chrome\\Chrome\\Application\\360chrome.exe")],
    userDataDir: null,
  },
  {
    id: "qq", name: "QQ浏览器", exeName: "QQBrowser.exe",
    exePaths: [join(PF86, "Tencent\\QQBrowser\\QQBrowser.exe"), join(PF, "Tencent\\QQBrowser\\QQBrowser.exe"), join(LA, "Tencent\\QQBrowser\\QQBrowser.exe"), "D:\\Tencent\\QQBrowser\\QQBrowser.exe", join("D:\\Program Files (x86)", "Tencent\\QQBrowser\\QQBrowser.exe")],
    userDataDir: null,
  },
];

export const BROWSER_IDS = BROWSERS.map((b) => b.id);

/** Browsers actually installed on this PC, in preference order. */
export function detectBrowsers() {
  const found = [];
  for (const b of BROWSERS) {
    const exe = b.exePaths.find((p) => p && existsSync(p));
    if (exe) found.push({ id: b.id, name: b.name, exe });
  }
  return found;
}
