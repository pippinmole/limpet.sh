import { BlockList, isIP } from "node:net";

export function trustedProxies(value = process.env.LIMPET_TRUSTED_PROXIES): string[] {
  const trusted = (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  proxyList(trusted);

  return trusted;
}

function proxyList(trusted: string[]) {
  const list = new BlockList();

  for (const entry of trusted) {
    const [host, prefix, ...extra] = entry.split("/");
    const version = isIP(host);
    const family = version === 4 ? "ipv4" : "ipv6";

    if (
      !version ||
      host.includes("%") ||
      extra.length ||
      (prefix !== undefined &&
        (!/^\d+$/.test(prefix) || Number(prefix) > (version === 4 ? 32 : 128)))
    )
      throw new Error("Invalid LIMPET_TRUSTED_PROXIES address or range.");

    if (prefix === undefined) list.addAddress(host, family);
    else list.addSubnet(host, Number(prefix), family);
  }

  return list;
}

// The web app must be reachable only through a trusted edge that appends
// the peer address. The request Headers API does not expose the TCP peer.
export function clientIp(headers: Headers, trusted: string[]): string | null {
  if (!trusted.length) return null;

  const proxies = proxyList(trusted);

  for (const item of (headers.get("x-forwarded-for") ?? "").split(",").reverse()) {
    const ip = item.trim();
    const version = isIP(ip);

    if (!version || ip.includes("%")) return null;

    if (!proxies.check(ip, version === 4 ? "ipv4" : "ipv6"))
      return version === 4 ? ip : new URL("http://[" + ip + "]").hostname.slice(1, -1);
  }

  return null;
}
