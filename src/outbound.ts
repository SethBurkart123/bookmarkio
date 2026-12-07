import { lookup } from "node:dns/promises";
import { BlockList } from "node:net";

/** Tests turn this on to reach their localhost fixtures; the app never does. */
export const outbound = { allowPrivate: false };

// Loopback, private, link-local, CGNAT, unspecified, multicast and reserved. BlockList matches IPv4-mapped IPv6 against the IPv4 rules.
const local = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16], ["224.0.0.0", 3]] as const)
  local.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) local.addSubnet(net, bits, "ipv6");

export async function checkPublic(url: URL) {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`Not an http(s) link: ${url.href}`);
  if (outbound.allowPrivate) return;
  for (const { address, family } of await lookup(url.hostname.replace(/^\[|\]$/g, ""), { all: true }))
    if (local.check(address, family === 6 ? "ipv6" : "ipv4")) throw Object.assign(new Error("That address is on your local network"), { name: "LocalNetwork" });
}

/**
 * fetch for addresses a saved page chose: public http(s) hosts only, checked again on every redirect.
 * shortcut: Bun's fetch resolves the host again rather than using the checked address, so a DNS answer that changes between the two (rebinding) still gets through; pin the address if Bun's fetch ever allows it.
 */
export async function fetchPublic(href: string | URL, init: RequestInit = {}): Promise<Response> {
  let url = new URL(href);
  for (let hop = 0; hop <= 5; hop++) {
    await checkPublic(url);
    const res = await fetch(url, { ...init, redirect: "manual" });
    const location = res.headers.get("location");
    if (res.status < 300 || res.status > 399 || !location) return res;
    await res.body?.cancel();
    url = new URL(location, url);
  }
  throw new Error("Too many redirects");
}
