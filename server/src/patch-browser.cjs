// Wire the browser tools into fsx-server.js: import, registration, lazy list.
const fs = require("fs");
const file = __dirname + "/fsx-server.js";
let src = fs.readFileSync(file, "utf8");
function rep(anchor, replacement) {
  const n = src.split(anchor).length - 1;
  if (n !== 1) { console.error("ANCHOR FAIL count=" + n, JSON.stringify(anchor.slice(0, 70))); process.exit(1); }
  src = src.replace(anchor, () => replacement);
}
rep(
  'import { registerDesktopTools } from "./desktop.js";',
  'import { registerDesktopTools } from "./desktop.js";\nimport { registerBrowserTools } from "./browser.js";',
);
rep(
  "  registerDesktopTools(registerTool, config, { text, failure });",
  "  registerDesktopTools(registerTool, config, { text, failure });\n  registerBrowserTools(registerTool, config, { text, failure });",
);
rep(
  "clipboard_set, notify, wait. Call with no arguments",
  "clipboard_set, notify, wait; browser: browser_launch, browser_pages, browser_navigate, browser_read, browser_click, browser_fill, browser_keys, browser_eval, browser_screenshot, browser_wait, browser_upload, browser_downloads. Call with no arguments",
);
fs.writeFileSync(file, src);
console.log("fsx-server.js wired for browser tools");
