import { networkInterfaces, homedir } from "node:os";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { promises as dns } from "node:dns";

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

/* ------------------------------------------------------------------ *
 * Bound-domain detection. A "bound domain" is any hostname that some
 * local mechanism forwards to this gateway's port: a tunnel (Cloudflare
 * Tunnel, frp, nZucchini, Tailscale Funnel/Serve), a local reverse proxy
 * (Caddy, nginx), or plain DNS pointing at this machine (verified by a
 * forward-confirmed reverse lookup). Every detector is local-only and
 * best-effort: config files in their usual places, the config paths of
 * already-running agent processes, and live local agent APIs. Nothing
 * here touches the network except the final DNS cross-check.
 * ------------------------------------------------------------------ */

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]", "::1"];

function serviceTargetsPort(service, port) {
  const m = String(service || "").match(/^(https?):\/\/([^\/:?#]+)(?::(\d+))?/i);
  if (!m) return false;
  if (!LOCAL_HOSTS.includes(m[2].toLowerCase())) return false;
  const svcPort = m[3] ? Number(m[3]) : (m[1].toLowerCase() === "https" ? 443 : 80);
  return svcPort === port;
}

function readTextFile(path) {
  try {
    if (!path || !existsSync(path)) return null;
    return readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  } catch { return null; }
}

/** cloudflared ingress: flat hostname/service pairs in config.yml. */
export function parseCloudflaredConfig(text, port) {
  const out = [];
  let hostname = null;
  for (const line of String(text).split(/\r?\n/)) {
    const h = line.match(/^\s*-?\s*hostname:\s*"?([^"\s]+)"?\s*$/);
    if (h) { hostname = h[1]; continue; }
    const s = line.match(/^\s*service:\s*"?([^"\s]+)"?\s*$/);
    if (s && hostname) {
      if (serviceTargetsPort(s[1], port)) out.push({ domain: hostname.replace(/\.$/, ""), source: "cloudflare-tunnel", url: "https://" + hostname.replace(/\.$/, "") });
      hostname = null;
    }
  }
  return out;
}

/** frp client config, INI ([proxy] sections) and TOML ([[proxies]])
 * dialects: a proxy whose localPort is the gateway port and that carries
 * custom_domains (or subdomain + subdomain_host) binds those domains. */
export function parseFrpConfig(text, port) {
  const out = [];
  let cur = null;
  const blocks = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (/^\[\[?[^\]]+\]\]?$/.test(line)) { cur = {}; blocks.push(cur); continue; }
    if (!cur) { cur = {}; blocks.push(cur); }
    const kv = line.match(/^([A-Za-z_]+)\s*=\s*(.+)$/);
    if (kv) cur[kv[1].toLowerCase()] = kv[2].trim();
  }
  const unq = (v) => String(v || "").replace(/^["']|["']$/g, "");
  for (const b of blocks) {
    const lp = Number(unq(b.localport || b.local_port || ""));
    if (lp !== port) continue;
    const type = unq(b.type || "http").toLowerCase();
    if (type !== "http" && type !== "https") continue;
    const scheme = type === "https" ? "https" : "http";
    const domains = [];
    const cd = String(b.customdomains || b.custom_domains || "");
    for (const m of cd.matchAll(/["']?([a-z0-9.-]+\.[a-z]{2,})["']?/gi)) domains.push(m[1]);
    const sub = unq(b.subdomain || "");
    const subHost = unq(b.subdomainhost || b.subdomain_host || "");
    if (sub && subHost) domains.push(sub + "." + subHost);
    for (const d of domains) out.push({ domain: d, source: "frp", url: scheme + "://" + d });
  }
  return out;
}

/** nZucchini config file (YAML): tunnels with a domain / hostname field
 * whose addr targets the gateway port. The live agent API is preferred;
 * this covers agents started without the API. */
export function parseNZucchiniConfig(text, port) {
  const out = [];
  let cur = null;
  const blocks = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, "");
    if (/^\s{2,4}[^\s#][^:]*:\s*$/.test(line) && !/^\s*(tunnels|endpoints):/.test(line)) { cur = {}; blocks.push(cur); continue; }
    if (!cur) continue;
    const kv = line.match(/^\s+([A-Za-z_]+):\s*(.+)$/);
    if (kv) cur[kv[1].toLowerCase()] = kv[2].trim().replace(/^["']|["']$/g, "");
  }
  for (const b of blocks) {
    const addr = String(b.addr || "");
    const addrPort = Number((addr.match(/:(\d+)$/) || [])[1] || (LOCAL_HOSTS.some((h) => addr.startsWith(h)) ? NaN : Number(addr) || NaN));
    if (addrPort !== port && Number(addr) !== port) continue;
    const domain = b.domain || b.hostname || "";
    if (domain) out.push({ domain, source: "nZucchini", url: "https://" + domain });
  }
  return out;
}

/** Caddyfile: site blocks whose reverse_proxy targets the gateway port. */
export function parseCaddyfile(text, port) {
  const out = [];
  let sites = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    const head = line.match(/^([^\s{]+(?:\s*,\s*[^\s{]+)*)\s*\{$/);
    if (head && !/^(if|route|handle|respond|rewrite)/.test(line)) {
      sites = head[1].split(",").map((s) => s.trim()).filter(Boolean);
      continue;
    }
    const rp = line.match(/^reverse_proxy\s+(\S+)/);
    if (rp && sites.length && serviceTargetsPort(rp[1].includes("://") ? rp[1] : "http://" + rp[1], port)) {
      for (const site of sites) {
        const hasScheme = /^https?:\/\//i.test(site);
        const host = site.replace(/^https?:\/\//i, "").replace(/:\d+$/, "");
        if (!host || host === "localhost") continue;
        const scheme = hasScheme ? site.slice(0, site.indexOf("://")) : (/:443$/.test(site) ? "https" : "http");
        out.push({ domain: host, source: "caddy", url: scheme + "://" + host });
      }
    }
    if (line === "}") sites = [];
  }
  return out;
}

/** nginx conf: if any proxy_pass targets the gateway port, the enclosing
 * servers' server_name values are bound domains. Brace nesting is not
 * tracked; this only fires on a real proxy_pass match, and "_" or
 * localhost names are ignored. */
export function parseNginxConf(text, port) {
  const src = String(text);
  const hasProxy = new RegExp("proxy_pass\\s+https?://(localhost|127\\.0\\.0\\.1)(:\\\\d+)?").test(src)
    && [...src.matchAll(/proxy_pass\s+https?:\/\/(?:localhost|127\.0\.0\.1)(?::(\d+))?/g)].some((m) => (m[1] ? Number(m[1]) : 80) === port);
  if (!hasProxy) return [];
  const ssl = /listen\s+[^;]*\bssl\b/.test(src);
  const out = [];
  for (const m of src.matchAll(/server_name\s+([^;]+);/g)) {
    for (const name of m[1].trim().split(/\s+/)) {
      if (name && name !== "_" && name !== "localhost" && name.includes(".")) {
        out.push({ domain: name, source: "nginx", url: (ssl ? "https" : "http") + "://" + name });
      }
    }
  }
  return out;
}

/** One CIM sweep for every known agent process: name -> [{exe, cmd}]. */
function agentProcesses() {
  if (process.platform !== "win32") return {};
  try {
    const out = execFileSync("powershell.exe", ["-NoProfile", "-Command",
      "Get-CimInstance Win32_Process | Where-Object { $_.Name -in 'cloudflared.exe','frpc.exe','nZucchini.exe','caddy.exe','nginx.exe','tailscale.exe','tailscaled.exe' } | ForEach-Object { $_.Name + '|' + $_.ExecutablePath + '|' + $_.CommandLine }"],
      { timeout: 4000, windowsHide: true }).toString();
    const map = {};
    for (const line of out.split(/\r?\n/)) {
      const a = line.indexOf("|");
      const b = a < 0 ? -1 : line.indexOf("|", a + 1);
      if (a < 0 || b < 0) continue;
      const name = line.slice(0, a).trim().toLowerCase();
      (map[name] = map[name] || []).push({ exe: line.slice(a + 1, b).trim(), cmd: line.slice(b + 1) });
    }
    return map;
  } catch { return {}; }
}

function argPath(cmd, flag) {
  const m = String(cmd || "").match(new RegExp(flag + "[= ]+\"?([^\" ]+)\"?"));
  return m ? m[1] : null;
}

function configFilesFor(procList, extraNames) {
  const paths = [];
  for (const p of procList || []) {
    const fromArg = argPath(p.cmd, "-c") || argPath(p.cmd, "--config") || argPath(p.cmd, "-config");
    if (fromArg) paths.push(fromArg);
    if (p.exe) for (const n of extraNames) paths.push(join(dirname(p.exe), n));
  }
  return paths;
}

async function fromNZucchiniApi(port) {
  try {
    const r = await fetch("http://127.0.0.1:4040/api/tunnels", { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return [];
    const j = await r.json().catch(() => null);
    const out = [];
    for (const t of (j && j.tunnels) || []) {
      const addr = String((t.config && t.config.addr) || "");
      const addrPort = Number((addr.match(/:(\d+)$/) || [])[1] || addr);
      if (addrPort !== port) continue;
      const pub = String(t.public_url || "");
      const host = (pub.match(/^https?:\/\/([^\/]+)/i) || [])[1];
      if (host) out.push({ domain: host, source: "nZucchini", url: pub.replace(/\/$/, "") });
    }
    return out;
  } catch { return []; }
}

function fromTailscale(procs, port) {
  const out = [];
  const exe = ((procs["tailscale.exe"] || [])[0] || {}).exe
    || (process.platform === "win32" ? join(process.env.ProgramFiles || "C:\\Program Files", "Tailscale", "tailscale.exe") : "tailscale");
  const runJson = (args) => {
    try { return JSON.parse(execFileSync(exe, args, { timeout: 3500, windowsHide: true }).toString()); }
    catch { return null; }
  };
  const status = runJson(["status", "--json"]);
  const dnsName = status && status.Self && String(status.Self.DNSName || "").replace(/\.$/, "");
  if (!dnsName) return out;
  for (const [verb, source] of [["funnel", "tailscale-funnel"], ["serve", "tailscale-serve"]]) {
    const j = runJson([verb, "status", "--json"]);
    const web = (j && j.Web) || {};
    for (const [hostPort, cfg] of Object.entries(web)) {
      const handlers = (cfg && cfg.Handlers) || {};
      const hit = Object.values(handlers).some((h) => h && serviceTargetsPort(String(h.Proxy || ""), port));
      if (hit) out.push({ domain: hostPort.replace(/:\d+$/, ""), source, url: "https://" + hostPort.replace(/:\d+$/, "") });
    }
  }
  return out;
}

/** Last resort, method-agnostic: a domain whose DNS records point at
 * this machine AND that the machine's addresses reverse-resolve to
 * (forward-confirmed). Catches plain DNS / DDNS bindings that no local
 * config describes. Generic ISP hostnames that embed the IP itself are
 * skipped: they add nothing over the bare IP. */
async function fromDnsVerification(publicIp, ipv6Hosts) {
  const out = [];
  const ips = [publicIp, ...(ipv6Hosts || [])].filter(Boolean);
  for (const ip of ips) {
    try {
      const names = await dns.reverse(ip);
      for (const name of names || []) {
        const host = String(name).replace(/\.$/, "").toLowerCase();
        if (!host.includes(".")) continue;
        if (host.replace(/[^0-9]/g, "").includes(ip.replace(/[^0-9]/g, "").slice(0, 6))) continue;
        const recs = await dns.lookup(host, { all: true }).catch(() => []);
        if (recs.some((r) => r.address.toLowerCase() === ip.toLowerCase())) {
          out.push({ domain: host, source: "dns", url: "http://" + host });
        }
      }
    } catch {}
  }
  return out;
}

let domainCache = { at: 0, port: 0, list: [] };
const DOMAIN_TTL = 10 * 60 * 1000;
const DOMAIN_NULL_TTL = 60 * 1000;

/** Every domain bound to this machine for the given port, best first.
 * Detectors, in order: Cloudflare Tunnel, nZucchini (live API, then
 * config), frp, Tailscale Funnel/Serve, Caddy, nginx, verified DNS. */
export async function detectBoundDomains(port, hints = {}) {
  const now = Date.now();
  const ttl = domainCache.list.length ? DOMAIN_TTL : DOMAIN_NULL_TTL;
  if (domainCache.port === port && now - domainCache.at < ttl) return domainCache.list;
  const found = [];
  const seenDomains = new Set();
  const add = (items) => {
    for (const it of items || []) {
      if (!it || !it.domain || seenDomains.has(it.domain)) continue;
      seenDomains.add(it.domain);
      found.push(it);
    }
  };
  const collect = (parser, paths) => {
    const seenPaths = new Set();
    for (const p of paths) {
      if (!p || seenPaths.has(p)) continue;
      seenPaths.add(p);
      const text = readTextFile(p);
      if (text) add(parser(text, port));
    }
  };
  try {
    const procs = agentProcesses();
    const home = homedir();
    const cfNames = ["config.yml", "config.yaml"];
    collect(parseCloudflaredConfig, [
      ...cfNames.map((n) => join(home, ".cloudflared", n)),
      ...cfNames.map((n) => join(home, "cloudflared", n)),
      ...(process.platform === "win32" ? cfNames.map((n) => join(process.env.ProgramData || "C:\\ProgramData", "cloudflared", n)) : []),
      ...configFilesFor(procs["cloudflared.exe"], cfNames),
    ]);
    add(await fromNZucchiniApi(port));
    collect(parseNZucchiniConfig, [
      join(home, ".config", "nZucchini", "nZucchini.yml"),
      join(home, ".nZucchini2", "nZucchini.yml"),
      join(home, "AppData", "Local", "nZucchini", "nZucchini.yml"),
      ...configFilesFor(procs["nZucchini.exe"], ["nZucchini.yml"]),
    ]);
    collect(parseFrpConfig, [
      join(home, "frp", "frpc.ini"), join(home, "frp", "frpc.toml"),
      "C:\\frp\\frpc.ini", "C:\\frp\\frpc.toml",
      ...configFilesFor(procs["frpc.exe"], ["frpc.ini", "frpc.toml", "frpc.yaml", "frpc.yml"]),
    ]);
    add(fromTailscale(procs, port));
    collect(parseCaddyfile, [
      join(home, "Caddyfile"),
      ...configFilesFor(procs["caddy.exe"], ["Caddyfile"]),
    ]);
    collect(parseNginxConf, [
      ...configFilesFor(procs["nginx.exe"], [join("conf", "nginx.conf"), "nginx.conf"]),
    ]);
    if (!found.length) add(await fromDnsVerification(hints.publicIp, hints.ipv6Hosts));
  } catch {}
  domainCache = { at: now, port, list: found };
  return found;
}

/** The single preferred bound domain (first detection), or null. */
export async function detectBoundDomain(port, hints = {}) {
  const list = await detectBoundDomains(port, hints);
  return list.length ? list[0].domain : null;
}

/** The URLs a client can use, local first, public second. Public prefers,
 * in order: the explicit publicHost setting, a domain bound to this
 * machine (any tunnel / proxy / DNS method), then the detected public IP. */
export async function endpointsFor(settings) {
  const port = settings.port;
  const local = "http://127.0.0.1:" + port + "/mcp";
  const ipv6Hosts = getGlobalIpv6();
  const tail = {
    ipv6: ipv6Hosts.map((a) => "http://[" + a + "]:" + port + "/mcp"),
    ipv6Hosts,
    reachableOnLan: settings.host !== "127.0.0.1" && settings.host !== "localhost",
  };
  const explicit = String(settings.publicHost || "").trim();
  if (explicit) {
    return {
      local,
      public: "http://" + explicit + ":" + port + "/mcp",
      publicHost: explicit,
      boundDomain: null,
      boundSource: null,
      boundDomains: [],
      publicSource: "setting",
      ipUrl: null,
      ...tail,
    };
  }
  const publicIp = await getPublicIp("");
  const ipUrl = publicIp ? "http://" + publicIp + ":" + port + "/mcp" : null;
  const bindings = await detectBoundDomains(port, { publicIp, ipv6Hosts });
  const primary = bindings[0] || null;
  if (primary) {
    return {
      local,
      public: primary.url + "/mcp",
      publicHost: primary.domain,
      boundDomain: primary.domain,
      boundSource: primary.source,
      boundDomains: bindings,
      publicSource: "domain",
      ipUrl,
      ...tail,
    };
  }
  return {
    local,
    public: ipUrl,
    publicHost: publicIp,
    boundDomain: null,
    boundSource: null,
    boundDomains: [],
    publicSource: publicIp ? "ip" : null,
    ipUrl,
    ...tail,
  };
}
