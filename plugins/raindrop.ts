import { csvRows, decodeHtml, definePlugin, platformLink, type Handoff } from "bookmarkio";

function* csvRecords(contents: string, required: string[]): Generator<Record<string, string>> {
  const rows = csvRows(contents);
  const header = rows.next().value;
  if (!header || !required.every((column) => header.includes(column)))
    throw new Error(`Expected a CSV export with columns ${required.join(", ")}`);
  for (const row of rows) {
    if (row.every((field) => !field)) continue;
    yield Object.fromEntries(header.map((key, i) => [key, row[i] ?? ""]));
  }
}

const clean = (s: string) => decodeHtml(s.replace(/<[^>]*>/g, "")).trim();
const iso = (ms: number) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : undefined);

function* parseNetscape(html: string): Iterable<Handoff> {
  const stack: string[] = [];
  let pending: string | undefined;
  const tokens = html.matchAll(/<dt>\s*<h3[^>]*>([\s\S]*?)<\/h3>|<dt>\s*<a\s([^>]*)>([\s\S]*?)<\/a>|<dl\b|<\/dl>/gi);
  for (const [raw, heading, attrs, title] of tokens) {
    if (/^<dl/i.test(raw)) {
      if (pending !== undefined) stack.push(pending);
      pending = undefined;
    } else if (/^<\/dl/i.test(raw)) {
      stack.pop();
    } else if (heading !== undefined) {
      pending = clean(heading);
    } else if (attrs !== undefined) {
      const href = clean(/href\s*=\s*"([^"]*)"/i.exec(attrs)?.[1] ?? /href\s*=\s*([^\s>]+)/i.exec(attrs)?.[1] ?? "");
      if (!href || !/^https?:\/\//i.test(href)) continue;
      const added = /add_date\s*=\s*"(\d+)"/i.exec(attrs)?.[1];
      const tags = /(?:^|\s)tags\s*=\s*"([^"]*)"/i.exec(attrs)?.[1];
      yield {
        handoff: true,
        url: href,
        title: clean(title ?? "") || href,
        folder: [...stack],
        savedAt: added ? iso(Number(added) * 1000) : undefined,
        ...(tags && { tags: clean(tags).split(",").map((s) => s.trim()).filter(Boolean) }),
      };
    }
  }
}

export default definePlugin({
  id: "raindrop",
  name: "Raindrop.io",
  site: "https://raindrop.io/",
  async *importFile(name, file) {
    const content = await file.text();
    if (/\.html?$/i.test(name)) {
      if (!/NETSCAPE-Bookmark-file|<dl\b/i.test(content)) throw new Error("Expected a Raindrop bookmark HTML export");
      yield* parseNetscape(content);
    } else if (/\.txt$/i.test(name)) {
      for (const line of content.split(/\r?\n/)) {
        const url = line.trim();
        if (/^https?:\/\//i.test(url) && URL.canParse(url)) yield { handoff: true, url };
      }
    } else {
      for (const row of csvRecords(content, ["url", "title"])) {
        const url = row.url!.trim();
        if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) continue;
        const created = Date.parse(row.created ?? "");
        yield {
          handoff: true,
          url,
          title: row.title,
          note: row.note || undefined,
          folder: (row.folder ?? "").split(/\s+\/\s+/).filter(Boolean),
          tags: (row.tags ?? "").split(",").map((tag) => tag.trim()).filter(Boolean),
          savedAt: Number.isFinite(created) ? new Date(created).toISOString() : undefined,
        };
      }
    }
  },
  ...platformLink("Raindrop.io", (url) => (/^(?:app\.)?raindrop\.io$/.test(url.hostname) && url.pathname !== "/" ? "Raindrop.io collection or bookmark" : undefined)),
});
