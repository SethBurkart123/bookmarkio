import { Readability, isProbablyReaderable } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";
import type { Attachment, Item, LinkMeta } from "./contracts";

const markdown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
const words = new Intl.Segmenter(undefined, { granularity: "word" });

export function extractArticle(source: string, url: string, page: LinkMeta): Pick<Item, "article" | "attachments"> {
  const { document } = parseHTML(source);
  if (!document.querySelector("article, [itemprop=articleBody]") && !isProbablyReaderable(document)) return {};
  for (const node of document.querySelectorAll("nav, [role=navigation], [hidden]")) node.remove();
  const base = URL.parse(document.querySelector("base[href]")?.getAttribute("href") ?? "", url)?.href ?? url;
  const videos = new Set<string>();
  for (const node of document.querySelectorAll("video, iframe[src]")) {
    const source = node.getAttribute("src") || node.querySelector("source[src]")?.getAttribute("src");
    const target = source && URL.parse(source, base);
    if (!target || !["http:", "https:"].includes(target.protocol) || target.username || target.password) continue;
    if (node.tagName === "IFRAME" && !/(?:^|\.)(youtube(?:-nocookie)?\.com|vimeo\.com|dailymotion\.com)$/.test(target.hostname)) continue;
    const link = document.createElement("a");
    link.href = target.href;
    link.textContent = node.getAttribute("title") || "Watch video";
    node.replaceWith(link);
    videos.add(target.href);
  }
  Object.defineProperties(document, { baseURI: { value: base }, documentURI: { value: url } });
  const parsed = new Readability(document, { maxElemsToParse: 50_000, serializer: node => node as HTMLElement }).parse();
  if (!parsed?.content || !parsed.textContent?.trim()) return {};

  const media = new Map<string, Attachment>();
  for (const node of parsed.content.querySelectorAll("a[href], img")) {
    const image = node.tagName === "IMG";
    const attr = image ? "src" : "href";
    const target = URL.parse(node.getAttribute(attr) ?? "");
    if (target && !target.username && !target.password && ["http:", "https:"].includes(target.protocol)) {
      if (image || videos.has(target.href)) media.set(target.href, { type: image ? "image" : "video", url: target.href });
    } else if (image) node.remove();
    else node.removeAttribute(attr);
  }
  const body = markdown.turndown(parsed.content.innerHTML);
  if (!body.trim()) return {};
  let wordCount = 0;
  for (const word of words.segment(parsed.textContent)) if (word.isWordLike) wordCount++;
  const article = {
    markdown: body,
    byline: parsed.byline || page.author,
    siteName: parsed.siteName || page.siteName,
    wordCount,
    readingMinutes: Math.max(1, Math.ceil(wordCount / 225)),
    archivedAt: new Date().toISOString(),
  };
  // Very long relative links can expand to several MiB once made absolute. Keep the last syncable archive.
  if (Buffer.byteLength(JSON.stringify(article)) > 4 * 1024 * 1024) return {};
  return { article, attachments: [...media.values()] };
}
