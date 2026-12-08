import type { PublicData } from "./public-data";

const xml = (text: string) => Bun.escapeHTML(text.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, ""));

export function collectionFeed(data: PublicData, description: string, url: string) {
  const items = data.items.map(item => {
    const date = Date.parse(item.savedAt);
    const link = item.url ? `<link>${xml(item.url)}</link>` : "";
    const published = Number.isFinite(date) ? `<pubDate>${new Date(date).toUTCString()}</pubDate>` : "";
    const excerpt = [item.text, item.note].filter(Boolean).join("\n\n");
    return `<item><guid isPermaLink="false">${xml(item.id)}</guid><title>${xml(item.title || item.text || "Untitled bookmark")}</title>${link}<description>${xml(excerpt)}</description>${published}</item>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${xml(data.title)}</title><link>${xml(url)}</link><description>${xml(description || data.title)}</description>${items.join("")}</channel></rss>`;
}
