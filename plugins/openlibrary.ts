import { blocks, definePlugin, mediaSrc, type Attachment, type MetricItem } from "bookmarkio";

export type Meta = { description: string; subjects: string[]; year?: string };

const textOf = (v: unknown) =>
  typeof v === "string" ? v : typeof (v as { value?: unknown })?.value === "string" ? (v as { value: string }).value : "";

function parseUrl(url: URL) {
  if (url.hostname !== "openlibrary.org" && url.hostname !== "www.openlibrary.org") return;
  const m = url.pathname.match(/^\/(works|books)\/(OL\d+[WM])(?:\/|$)/);
  if (!m || (m[1] === "works") !== m[2]!.endsWith("W")) return;
  return { id: m[2]!, path: `/${m[1]}/${m[2]}` };
}

export default definePlugin<Meta>({
  id: "openlibrary",
  name: "Open Library",
  site: "https://openlibrary.org",
  match(url) {
    const p = parseUrl(url);
    return p ? { externalId: p.id, url: `https://openlibrary.org${p.path}` } : undefined;
  },
  async read(url, ctx) {
    const p = parseUrl(url);
    if (!p) return;
    const canonical = `https://openlibrary.org${p.path}`;
    try {
      const w = await ctx.json<any>(`https://openlibrary.org${p.path}.json`);
      const authorKey: string | undefined = w.authors?.[0]?.author?.key ?? w.authors?.[0]?.key;
      const author = authorKey
        ? await ctx.json<any>(`https://openlibrary.org${authorKey}.json`).then((a) => a.name as string).catch(() => undefined)
        : undefined;
      const description = textOf(w.description);
      const covers = new Set((w.covers as number[] | undefined)?.filter((c) => c > 0));
      const year = (w.first_publish_date ?? w.publish_date)?.match(/\d{4}/)?.[0];
      const attachments: Attachment[] = [...covers].map((cover) => ({
        type: "image",
        url: `https://covers.openlibrary.org/b/id/${cover}-M.jpg`,
        width: 180,
        height: 270,
        alt: w.title,
      }));
      return {
        externalId: p.id,
        url: canonical,
        title: w.title,
        author: author || undefined,
        creator: author ? { name: author, url: authorKey ? `https://openlibrary.org${authorKey}` : undefined } : undefined,
        site: { name: "Open Library" },
        text: [w.title, author, description].filter(Boolean).join("\n\n"),
        attachments,
        meta: { description, subjects: w.subjects ?? [], year },
      };
    } catch {
      const page = await ctx.page();
      return ctx.fallback<Meta>({
        externalId: p.id,
        url: canonical,
        site: { name: "Open Library" },
        meta: { description: page.description ?? "", subjects: [] },
      });
    }
  },
  render(b, view) {
    const m = b.meta;
    const allSubjects = m.subjects ?? [];
    const subjects = view === "card" ? allSubjects.slice(0, 12) : allSubjects;
    const [cover, ...moreCovers] = b.attachments.filter((a) => a.type === "image");
    const metrics: MetricItem[] = [
      ...(b.author ? [{ icon: "book" as const, label: b.author, url: b.creator?.url }] : []),
      ...(m.year ? [{ icon: "calendar" as const, label: m.year }] : []),
    ];
    return {
      layout: view === "card" && cover ? "media-aside" : undefined,
      blocks: blocks(
        cover && {
          kind: "media",
          items: [{
            type: "image",
            src: mediaSrc(cover),
            width: cover.width ?? 180,
            height: cover.height ?? 270,
            aspect: 2 / 3,
            alt: cover.alt ?? b.title ?? "",
          }],
        },
        { kind: "title", text: b.title ?? b.externalId, suffix: m.year },
        metrics.length > 0 && { kind: "metrics", items: metrics },
        m.description && { kind: "text", content: m.description, clamp: view === "card" ? 3 : undefined },
        subjects.length > 0 && {
          kind: "chips",
          items: subjects.map((label) => ({ label })),
          singleLine: view === "card",
        },
        view === "detail" && moreCovers.length > 0 && {
          kind: "media",
          layout: "gallery",
          items: moreCovers.map((a) => ({
            type: "image" as const,
            src: mediaSrc(a),
            width: a.width ?? 180,
            height: a.height ?? 270,
            aspect: 2 / 3,
            alt: a.alt ?? "",
          })),
        },
      ),
    };
  },
});
