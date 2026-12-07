import { loadConfig } from "./src/config.js";
import { createApp } from "./src/fsx-server.js";

const config = loadConfig();
const app = createApp(config);
const listener = app.listen(config.port, config.host, () => {
  const line = [
    "dsh-mcp-anywhere up",
    "  url    http://" + config.host + ":" + config.port + "/mcp",
    "  token  " + config.token + "  (" + config.tokenSource + ")",
    "  root   " + config.root,
    "  dsh    " + config.dshExe + "  profile=" + config.dshProfile,
  ];
  // stdout only: keep the token out of any file log.
  process.stdout.write(line.join("\n") + "\n");
});

const stop = () => { listener.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
