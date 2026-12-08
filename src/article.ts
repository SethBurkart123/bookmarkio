import { Readability, isProbablyReaderable } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";
import type { Item, LinkMeta } from "./contracts";

const markdown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
const words = new Intl.Segmenter(undefined, { granularity: "word" });

export function extractArticle(source: string, url: string, page: LinkMeta): Pick<Item, "article" | "attachments"> {
  const { document } = parseHTML(source);
  if (!document.querySelector("article, [itemprop=articleBody]") && !isProbablyReaderable(document)) return {};
  for (const node of document.querySelectorAll("nav, [role=navigation], [hidden]")) node.remove();
  const base = URL.parse(document.querySelector("base[href]")?.getAttribute("href") ?? "", url)?.href ?? url;
  Object.defineProperties(document, { baseURI: { value: base }, documentURI: { value: url } });
  const parsed = new Readability(document, { maxElemsToParse: 50_000, serializer: node => node as HTMLElement }).parse();
  if (!parsed?.content || !parsed.textContent?.trim()) return {};

  const images = new Set<string>();
  for (const node of parsed.content.querySelectorAll("a[href], img")) {
    const image = node.tagName === "IMG";
    const attr = image ? "src" : "href";
    const target = URL.parse(node.getAttribute(attr) ?? "");
    if (target && !target.username && !target.password && ["http:", "https:"].includes(target.protocol)) {
      if (image && images.size < 24) images.add(target.href);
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
  return { article, attachments: [...images].map(url => ({ type: "image", url })) };
}
