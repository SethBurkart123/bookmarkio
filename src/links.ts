import type { Bookmark, LinkMeta } from "./contracts";
import { loadPlugins } from "./plugins";
import { store } from "./store";

const MAX_CHARS = 2_000_000; // YouTube's Open Graph tags sit about 870 KB into the page
const TRACKING = /^(utm_.*|fbclid|gclid|si)$/;
const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** HTMLRewriter hands over attributes and text with their entities still encoded. */
const decode = (s: string) =>
  s.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (m, e: string) => (e[0] === "#" ? String.fromCodePoint(Number(`0${e.slice(1)}`)) : (ENTITIES[e.toLowerCase()] ?? m)));

/** Same link, same string: no fragment, no tracking parameters. */
function normalise(url: URL): string {
  const clean = new URL(url);
  clean.hash = "";
  for (const key of [...clean.searchParams.keys()]) if (TRACKING.test(key)) clean.searchParams.delete(key);
  return clean.href;
}

function httpUrl(href: string, base?: string): URL | undefined {
  try {
    const url = new URL(href, base);
    return url.protocol === "http:" || url.protocol === "https:" ? url : undefined;
  } catch {}
}

/** The start of the page's HTML (empty for an error status or non-HTML) and the URL it ended up at. */
async function fetchPage(url: URL): Promise<{ source: string; finalUrl: string }> {
  try {
    const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "text/html,*/*" }, signal: AbortSignal.timeout(10_000) });
    let source = "";
    if (res.ok && res.headers.get("content-type")?.includes("html")) {
      const decoder = new TextDecoder();
      for await (const chunk of res.body!) {
        source += decoder.decode(chunk, { stream: true });
        if (source.length > MAX_CHARS) break; // leaving the loop cancels the download
      }
    } else await res.body?.cancel();
    return { source, finalUrl: res.url };
  } catch (e) {
    throw new Error(`Could not reach ${url.hostname}: ${e instanceof Error ? e.message : e}`);
  }
}

async function readMeta(url: URL): Promise<LinkMeta> {
  const { source, finalUrl } = await fetchPage(url);
  const tags: Record<string, string> = {};
  const rels: Record<string, string> = {};
  let title = "";
  let titleDone = false;
  await new HTMLRewriter()
    .on("meta, link", {
      element(e) {
        const key = e.getAttribute("property") ?? e.getAttribute("name") ?? e.getAttribute("itemprop");
        const content = e.getAttribute("content");
        if (key && content) tags[key.toLowerCase()] ??= decode(content);
        const href = e.getAttribute("href");
        if (e.tagName === "link" && href) for (const rel of e.getAttribute("rel")?.toLowerCase().split(/\s+/) ?? []) rels[rel] ??= decode(href);
      },
    })
    .on('[itemprop="author"] [itemprop="name"]', {
      element(e) {
        const name = e.getAttribute("content");
        if (name) tags["schema:author"] ??= decode(name);
      },
    })
    .on("title", {
      text(t) {
        if (!titleDone) title += t.text;
        titleDone ||= t.lastInTextNode;
      },
    })
    .transform(new Response(source))
    .text();

  const first = (...keys: string[]) => keys.map((k) => tags[k]?.trim()).find(Boolean);
  const link = (href?: string) => (href ? httpUrl(href, finalUrl) : undefined);
  const host = new URL(finalUrl).hostname.replace(/^www\./, "");
  const published = Date.parse(first("article:published_time", "datepublished", "date") ?? "");
  return {
    url: normalise(link(rels.canonical) ?? link(first("og:url")) ?? new URL(finalUrl)),
    title: first("og:title", "twitter:title") ?? (decode(title).trim() || host),
    siteName: first("og:site_name", "application-name") ?? host,
    description: first("og:description", "twitter:description", "description"),
    image: link(first("og:image:secure_url", "og:image", "twitter:image", "twitter:image:src"))?.href,
    favicon: link(rels.icon ?? rels["apple-touch-icon"] ?? "/favicon.ico")?.href,
    // article:author is often a profile URL, not a name.
    author: [first("author"), first("schema:author"), first("article:author"), first("twitter:creator")].find((a) => a && !httpUrl(a)),
    publishedAt: Number.isNaN(published) ? undefined : new Date(published).toISOString(),
  };
}

/** What a pasted link would be stored as: the stored bookmark if it is already saved. Throws a readable error otherwise. */
export async function resolveLink(href: string): Promise<Bookmark> {
  const url = httpUrl(href);
  if (!url) throw new Error(`Not an http(s) link: ${href}`);
  const page = await readMeta(url);
  // web takes every link, so the others are asked first.
  const plugins = (await loadPlugins()).sort((a, b) => Number(a.id === "web") - Number(b.id === "web"));
  for (const plugin of plugins) {
    const item = plugin.fromUrl?.(url, page);
    if (!item) continue;
    // Under the plugin's account when there is one, so the link merges with its synced copy.
    const accountId = store.accounts().find((a) => a.plugin === plugin.id)?.id ?? plugin.id;
    const id = `${accountId}:${item.externalId}`;
    return store.bookmark(id) ?? {
      ...item,
      id,
      accountId,
      plugin: plugin.id,
      savedAt: new Date().toISOString(),
      attachments: item.attachments ?? [],
      meta: item.meta ?? {},
      collections: ["Links"],
      tags: [],
    };
  }
  throw new Error("No plugin takes links: plugins/web.ts is missing");
}
