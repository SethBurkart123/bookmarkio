import {
  normalizeView,
  type Bookmark,
  type EnrichContext,
  type Item,
  type LinkMeta,
  type Plugin,
  type SerializedView,
} from "../src/contracts";
import { createPublicContext } from "../src/sdk";
import { renderViewToHtml } from "../src/server/view-html";

export async function readPlugin<Meta = Record<string, unknown>>(
  plugin: Plugin<Meta>,
  href: string | URL,
  page?: Partial<LinkMeta>,
): Promise<Item<Meta> | undefined> {
  const url = href instanceof URL ? href : new URL(href);
  const fullPage: LinkMeta = {
    url: url.href,
    title: url.hostname,
    siteName: url.hostname,
    ...page,
  };
  const ctx = createPublicContext(url, async () => fullPage);
  if (plugin.match) {
    if (plugin.match(url)) {
      if (plugin.read) return plugin.read(url, ctx);
    } else if (plugin.probe) {
      return plugin.probe(url, ctx);
    } else {
      return undefined;
    }
  }
  if (plugin.probe) return plugin.probe(url, ctx);
  if (plugin.read) return plugin.read(url, ctx);
  if (plugin.fromUrl) return plugin.fromUrl(url, fullPage);
  return undefined;
}

export function renderView<Meta = Record<string, unknown>>(
  plugin: Plugin<Meta>,
  bookmark: Bookmark<Meta> | Bookmark,
  mode: "card" | "detail" = "detail",
): SerializedView {
  return normalizeView(plugin.render(bookmark as Bookmark<Meta>, mode));
}

export function renderHtml<Meta = Record<string, unknown>>(
  plugin: Plugin<Meta>,
  bookmark: Bookmark<Meta> | Bookmark,
  mode: "card" | "detail" = "detail",
): string {
  const view = renderView(plugin, bookmark, mode);
  return String(renderViewToHtml(view, bookmark as Bookmark, mode));
}

export function makeEnrichCtx(overrides: Partial<EnrichContext> = {}): EnrichContext {
  const pub = createPublicContext(new URL("https://example.com"), async () => ({
    url: "https://example.com",
    title: "example.com",
    siteName: "example.com",
  }));
  return {
    fetch: pub.fetch,
    json: pub.json,
    text: pub.text,
    screenshot: async () => undefined,
    quickLook: async () => undefined,
    ...overrides,
  };
}
