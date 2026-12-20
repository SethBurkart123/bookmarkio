import type { Handoff } from "../../src/contracts";
import { csvRecords } from "./csv";

/** One saved link found in a browser's data files. */
export type Entry = {
  url: string;
  title: string;
  folder: string[]; // the folder path above it, outermost first
  addedAt?: string; // ISO
  tags?: string[];
  readingList?: boolean;
};

const web = (url: string) => /^https?:\/\//i.test(url) && URL.canParse(url);

/** Chromium, WebKit and Gecko count dates from different epochs, all in microseconds. */
const CHROMIUM_EPOCH = Date.UTC(1601, 0, 1);
const iso = (ms: number) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : undefined);
const chromiumDate = (micro: unknown) => iso(CHROMIUM_EPOCH + Number(micro) / 1000);

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** A Chromium Bookmarks file: bookmark_bar, other, synced and, in some versions, reading_list. */
export function parseChromium(json: unknown): Entry[] {
  const out: Entry[] = [];
  const roots = (json as { roots?: Record<string, unknown> })?.roots ?? {};
  const walk = (node: Record<string, unknown>, folder: string[], readingList: boolean) => {
    if (node.type === "url" && web(text(node.url)))
      out.push({ url: text(node.url), title: text(node.name) || text(node.url), folder, addedAt: chromiumDate(node.date_added), readingList });
    else if (Array.isArray(node.children)) for (const child of node.children) if (child && typeof child === "object") walk(child as Record<string, unknown>, node.type === "folder" ? [...folder, text(node.name)] : folder, readingList);
  };
  for (const [key, root] of Object.entries(roots)) {
    if (!root || typeof root !== "object") continue;
    const reading = key === "reading_list";
    walk({ ...(root as Record<string, unknown>), type: "folder" }, [], reading);
  }
  return out;
}

/** A Netscape bookmark file (what every browser exports as HTML). */
export function parseNetscape(html: string): Entry[] {
  const out: Entry[] = [];
  const stack: string[] = [];
  let pending: string | undefined;
  const tokens = html.matchAll(/<dt>\s*<h3[^>]*>([\s\S]*?)<\/h3>|<dt>\s*<a\s([^>]*)>([\s\S]*?)<\/a>|<dl\b|<\/dl>/gi);
  for (const t of tokens) {
    const [raw, heading, attrs, title] = t;
    if (/^<dl/i.test(raw)) {
      if (pending !== undefined) stack.push(pending);
      pending = undefined;
    } else if (/^<\/dl/i.test(raw)) stack.pop();
    else if (heading !== undefined) pending = decode(heading);
    else if (attrs !== undefined) {
      const href = decode(/href\s*=\s*"([^"]*)"/i.exec(attrs)?.[1] ?? /href\s*=\s*([^\s>]+)/i.exec(attrs)?.[1] ?? "");
      if (!href || !web(href)) continue;
      const added = /add_date\s*=\s*"(\d+)"/i.exec(attrs)?.[1];
      const tags = /(?:^|\s)tags\s*=\s*"([^"]*)"/i.exec(attrs)?.[1];
      out.push({ ...(tags && { tags: decode(tags).split(",").map(s => s.trim()).filter(Boolean) }), url: href, title: decode(title ?? "") || href, folder: [...stack], addedAt: added ? iso(Number(added) * 1000) : undefined });
    }
  }
  return out;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) =>
  s.replace(/<[^>]*>/g, "").replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => {
    if (e[0] === "#") return String.fromCodePoint(e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
    return ENTITIES[e.toLowerCase()] ?? m;
  }).trim();

/** Pinboard's JSON export: one object per link, tags space-separated. */
function* parsePinboard(json: unknown): Generator<Handoff> {
  if (!Array.isArray(json)) throw new Error("Expected a Pinboard JSON export");
  for (const p of json) {
    if (!web(text(p?.href))) continue;
    yield { handoff: true, url: p.href, title: text(p.description) || undefined, note: text(p.extended) || undefined, savedAt: iso(Date.parse(text(p.time))), tags: text(p.tags).split(" ").filter(Boolean), folder: p.toread === "yes" ? ["Unread"] : [] };
  }
}

/** Instapaper's CSV export: URL, Title, Selection, Folder, Timestamp (seconds). */
function* parseInstapaper(csv: string): Generator<Handoff> {
  for (const r of csvRecords(csv, ["URL", "Title", "Folder", "Timestamp"])) {
    if (!web(r.URL!)) continue;
    yield { handoff: true, url: r.URL!, title: r.Title || undefined, note: r.Selection || undefined, folder: [r.Folder!].filter(Boolean), savedAt: iso(Number(r.Timestamp) * 1000) };
  }
}

/** Any browser's HTML or Chromium JSON export, Pinboard's JSON or Instapaper's CSV. */
export async function* importFile(name: string, file: File): AsyncIterable<Handoff> {
  const contents = await file.text();
  const start = contents.trimStart()[0];
  if (start === "[") return yield* parsePinboard(JSON.parse(contents));
  if (/\.csv$/i.test(name)) return yield* parseInstapaper(contents);
  const entries = name.endsWith(".json") || start === "{" ? parseChromium(JSON.parse(contents)) : parseNetscape(contents);
  for (const { url, title, folder, addedAt, tags } of entries) yield { handoff: true, url, title, folder, savedAt: addedAt, tags };
}
