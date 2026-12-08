import { lookup } from "node:dns/promises";
import { get as http } from "node:http";
import { get as https } from "node:https";
import { BlockList } from "node:net";

// Metadata is optional. Only dial a checked public address, including on redirects.
const blocked = new BlockList();
for (const [ip, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) blocked.addSubnet(ip, prefix, "ipv4");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [ip, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16]] as const) blocked.addSubnet(ip, prefix, "ipv6");

export async function fetchTitle(href: string): Promise<string | undefined> {
  const signal = AbortSignal.timeout(2500);
  try {
    let url = new URL(href);
    for (let hop = 0; hop < 3; hop++) {
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port) return;
      const hostname = url.hostname.replace(/^\[|\]$/g, "");
      const addresses = await Promise.race([
        lookup(hostname, { all: true }),
        new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })),
      ]);
      const address = addresses.toSorted((a, b) => a.family - b.family).find(a => a.family === 4 ? !blocked.check(a.address, "ipv4") : globalV6.check(a.address, "ipv6") && !blocked.check(a.address, "ipv6"));
      if (!address || signal.aborted) return;
      const get = url.protocol === "https:" ? https : http;
      // Use the numeric destination directly. Host and TLS SNI still identify the original site.
      const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
        get({ protocol: url.protocol, hostname: address.address, servername: hostname, path: url.pathname + url.search,
          headers: { host: url.host, accept: "text/html", "accept-encoding": "identity" }, agent: false, signal }, resolve).on("error", reject);
      });
      try {
        if (response.statusCode && response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
          url = new URL(response.headers.location, url);
          continue;
        }
        if (response.statusCode !== 200 || !response.headers["content-type"]?.includes("text/html")) return;
        let head = "";
        response.setEncoding("utf8");
        for await (const chunk of response) {
          head += String(chunk).slice(0, 65536 - head.length);
          const match = head.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
          if (match) return match[1]!.replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/&#39;/g, "'").replace(/\s+/g, " ").trim().slice(0, 500) || undefined;
          if (head.length >= 65536 || /<\/head>/i.test(head)) break;
        }
        return;
      } finally { response.destroy(); }
    }
  } catch { return; }
}
