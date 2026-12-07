let cached = { at: 0, ip: null };
const TTL = 10 * 60 * 1000;

/** Detect the public address; a failure is reported as unknown, never guessed. */
export async function getPublicIp(explicit) {
  if (explicit) return explicit;
  if (cached.ip && Date.now() - cached.at < TTL) return cached.ip;
  for (const url of ["https://api.ipify.org", "https://ifconfig.me/ip"]) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(4000) });
      if (!response.ok) continue;
      const text = (await response.text()).trim();
      if (/^[0-9a-fA-F:.]+$/.test(text) && text.includes(".")) {
        cached = { at: Date.now(), ip: text };
        return text;
      }
    } catch {}
  }
  return null;
}

/** The URLs a client can use, local first, public second. */
export async function endpointsFor(settings) {
  const port = settings.port;
  const publicIp = await getPublicIp(settings.publicHost);
  const local = "http://127.0.0.1:" + port + "/mcp";
  const exposed = publicIp ? "http://" + publicIp + ":" + port + "/mcp" : null;
  return {
    local,
    public: exposed,
    publicHost: publicIp,
    reachableOnLan: settings.host !== "127.0.0.1" && settings.host !== "localhost",
  };
}
