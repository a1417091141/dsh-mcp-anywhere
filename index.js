import { GatewayControl } from "./src/service.js";
import { registerRoutes } from "./src/routes.js";
import { registerTools } from "./src/tools.js";

export const name = "mcp-anywhere";

/**
 * Mount the control service, its Web route and its agent tools for one config.
 * The service is declared with ctx.provide(): Cordis refuses to assign a
 * property that no plugin provides, and a plain ctx.set() throws there.
 * The route and the tools both wait for their host service through ctx.inject,
 * because neither exists yet when this plugin activates.
 */
export function apply(ctx, config = {}) {
  const service = new GatewayControl(config);
  const disposers = [];

  if (typeof ctx.provide === "function") {
    disposers.push(ctx.provide("gatewayControl", service));
  }

  ctx.inject(["webServer"], (scoped) => {
    try {
      disposers.push(registerRoutes(scoped, service));
    } catch (error) {
      ctx.logger?.warn?.(error instanceof Error ? error : new Error(String(error)));
    }
  });

  // Hold the tool disposer so unloading the plugin also unregisters the tools.
  ctx.inject(["tools"], (scoped) => {
    registerTools(scoped, service).then((dispose) => { disposers.push(dispose); }, (error) => {
      ctx.logger?.warn?.(error instanceof Error ? error : new Error(String(error)));
    });
  });

  // Honour the saved autostart flag: start once if it is on and nothing answers.
  service.status().then((status) => {
    if (status.settings?.autostart && !status.running) {
      const started = service.start();
      ctx.logger?.info?.("gateway-control: 按设置自启网关，pid=" + started.pid);
    }
  }).catch((error) => {
    ctx.logger?.warn?.(error instanceof Error ? error : new Error(String(error)));
  });

  return () => {
    // Follow-DSH mode: the gateway stops with the host. stopGateway delivers
    // its kill synchronously, before its first await, so this takes effect
    // even though dispose itself cannot await anything.
    try {
      if (service.settings()?.followDshStop) Promise.resolve(service.stop()).catch(() => {});
    } catch {}
    for (const dispose of disposers.reverse()) {
      try { dispose?.(); } catch (error) { ctx.logger?.warn?.(error instanceof Error ? error : new Error(String(error))); }
    }
  };
}

export { GatewayControl };
