import { loadConfig } from "./src/gateway/config.js";
import { createApp } from "./src/gateway/fsx-server.js";

const config = loadConfig();
const app = createApp(config);
let v6Listener = null;
const listener = app.listen(config.port, config.host, () => {
  const line = [
    "dsh-mcp-anywhere up",
    "  url    http://" + config.host + ":" + config.port + "/mcp",
    "  token  " + (config.token.length > 8 ? config.token.slice(0, 4) + "\u2026" + config.token.slice(-4) : "****") + "  (" + config.tokenSource + ")",
    "  root   " + config.root,
    "  dsh    " + config.dshExe + "  profile=" + config.dshProfile,
  ];
  // stdout only: keep the token out of any file log.
  process.stdout.write(line.join("\n") + "\n");
});

// Bound to the IPv4 wildcard: also try a pure-IPv6 listener on the same
// port, so networks with public IPv6 but no public IPv4 can still be
// reached directly. The app (and its sessions) is shared by both.
if (config.host === "0.0.0.0") {
  try {
    v6Listener = app.listen({ port: config.port, host: "::", ipv6Only: true }, () => {
      process.stdout.write("dsh-mcp-anywhere ipv6 listening on port " + config.port + "\n");
    });
    v6Listener.on("error", () => { v6Listener = null; });
  } catch { v6Listener = null; }
}

const stop = () => { try { if (v6Listener) v6Listener.close(); } catch {} listener.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
