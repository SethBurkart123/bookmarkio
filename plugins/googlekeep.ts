import { definePlugin, exportFiles, platformLink, type Handoff } from "bookmarkio";
import { parseHTML } from "linkedom";
import { z } from "zod";

const noteSchema = z.object({
  createdTimestampUsec: z.number(),
  title: z.string().optional(),
  textContent: z.string().optional(),
  textContentHtml: z.string().optional(),
  isTrashed: z.boolean().optional(),
  listContent: z.array(z.object({ text: z.string().optional(), textHtml: z.string().optional() })).optional(),
  labels: z.array(z.object({ name: z.string() })).optional(),
  annotations: z.array(z.object({ url: z.string().optional(), title: z.string().optional() })).optional(),
});

function* links(note: z.infer<typeof noteSchema>): Iterable<Handoff> {
  if (note.isTrashed) return;
  const urls = new Map<string, string | undefined>();
  function add(href: string, title?: string) {
    const url = URL.parse(href);
    if (url && (url.protocol === "http:" || url.protocol === "https:") && !urls.has(url.href))
      urls.set(url.href, title?.trim() || undefined);
  }
  for (const link of note.annotations ?? []) if (link.url) add(link.url, link.title);
  const parts = [{ text: note.textContent, textHtml: note.textContentHtml }, ...(note.listContent ?? [])];
  for (const part of parts) {
    if (part.textHtml) {
      const { document } = parseHTML(part.textHtml);
      for (const a of document.querySelectorAll("a[href]")) add(a.getAttribute("href")!, a.textContent ?? undefined);
    }
    if (part.text) {
      Bun.markdown.render(part.text, {
        link(content, { href }) {
          add(href);
          return content;
        },
      }, { autolinks: true });
    }
  }
  const body = parts.map((p) => p.text).filter(Boolean).join("\n");
  const saved = new Date(note.createdTimestampUsec / 1_000);
  for (const [url, title] of urls) {
    yield {
      handoff: true,
      url,
      title: title ?? note.title,
      tags: note.labels?.map((label) => label.name),
      savedAt: Number.isFinite(saved.getTime()) ? saved.toISOString() : undefined,
      note: body || undefined,
    };
  }
}

export default definePlugin({
  id: "googlekeep",
  name: "Google Keep",
  site: "https://keep.google.com",
  async *importFile(name, file) {
    const zip = /\.zip$/i.test(name);
    for await (const member of exportFiles(file, (path) => (zip ? /(?:^|\/)Keep\/[^/]+\.json$/i.test(path) : /\.json$/i.test(path)))) {
      const parsed = noteSchema.safeParse(await member.json());
      if (parsed.success) yield* links(parsed.data);
      else if (!zip) throw new Error("Expected a Google Keep note JSON file from Takeout.");
    }
  },
  ...platformLink("Google Keep", (url) => (url.hostname === "keep.google.com" && /(?:#|\/)NOTE\//i.test(url.href) ? "Google Keep note" : undefined)),
});
