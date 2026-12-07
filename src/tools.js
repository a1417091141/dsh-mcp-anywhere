/**
 * The host supplies @deepseek-ai/dsh-tools at runtime; a plugin resolves it the
 * same way other third-party bundles do, dynamically, so a plain static import
 * does not make the whole bundle unresolvable outside the host process.
 */
async function loadDefineTool() {
  const mod = await import("@deepseek-ai/dsh-tools");
  if (typeof mod.defineTool !== "function") throw new Error("@deepseek-ai/dsh-tools exports no defineTool");
  return mod.defineTool;
}

/**
 * Agent tools mirror the panel's operations one-for-one, so a person and the
 * model drive the same methods and cannot drift apart.
 */
export async function registerTools(ctx, service) {
  const defineTool = await loadDefineTool();
  const disposers = [];

  disposers.push(ctx.tools.register(defineTool({
    name: "gateway_status",
    description: "Report whether the public MCP gateway is running, on which port, and whether a token is set.",
    parameters: {},
    output: { schema: { type: "object" }, render: (_a, value) => [{ type: "text", text: JSON.stringify(value, null, 2) }] },
    async execute() { return service.status(); },
  })));

  disposers.push(ctx.tools.register(defineTool({
    name: "gateway_control",
    description: "Start, stop or restart the public MCP gateway on this machine.",
    parameters: {
      action: { type: "string", required: true, description: "start, stop or restart" },
    },
    output: { schema: { type: "object" }, render: (_a, value) => [{ type: "text", text: JSON.stringify(value, null, 2) }] },
    async execute(args) {
      if (args.action === "start") return service.start();
      if (args.action === "stop") return service.stop();
      if (args.action === "restart") return service.restart();
      return { error: 'action must be "start", "stop" or "restart"' };
    },
  })));

  disposers.push(ctx.tools.register(defineTool({
    name: "gateway_set_token",
    description: "Replace the gateway bearer token. Restart the gateway for it to take effect.",
    parameters: {
      token: { type: "string", description: "New token, at least 16 characters; omit to generate a random one" },
      restart: { type: "boolean", description: "Restart now so the new token is accepted" },
    },
    output: { schema: { type: "object" }, render: (_a, value) => [{ type: "text", text: JSON.stringify(value, null, 2) }] },
    async execute(args) {
      const result = service.setToken(args.token);
      if (args.restart) return { ...result, ...(await service.restart()) };
      return result;
    },
  })));

  return () => disposers.forEach((dispose) => dispose?.());
}
