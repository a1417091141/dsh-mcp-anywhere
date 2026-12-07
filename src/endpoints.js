import { networkInterfaces } from "node:os";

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

/** Global unicast IPv6 addresses on this machine's interfaces. The public
 * IPv4 probe above can never see these (it insists on an address containing
 * a dot), so they are enumerated locally instead. Only 2000::/3 counts:
 * link-local fe80::/10 addresses never leave the LAN segment. */
export function getGlobalIpv6() {
  const found = [];
  try {
    for (const list of Object.values(networkInterfaces())) {
      for (const ni of list || []) {
        if (ni.family !== "IPv6" || ni.internal) continue;
        const addr = String(ni.address || "").toLowerCase().split("%")[0];
        if (/^[23][0-9a-f]{3}:/.test(addr) && !found.includes(addr)) found.push(addr);
      }
    }
  } catch {}
  return found;
}

/** The URLs a client can use, local first, public second. */
export async function endpointsFor(settings) {
  const port = settings.port;
  const publicIp = await getPublicIp(settings.publicHost);
  const local = "http://127.0.0.1:" + port + "/mcp";
  const exposed = publicIp ? "http://" + publicIp + ":" + port + "/mcp" : null;
  const ipv6Hosts = getGlobalIpv6();
  return {
    local,
    public: exposed,
    publicHost: publicIp,
    ipv6: ipv6Hosts.map((a) => "http://[" + a + "]:" + port + "/mcp"),
    ipv6Hosts,
    reachableOnLan: settings.host !== "127.0.0.1" && settings.host !== "localhost",
  };
}
