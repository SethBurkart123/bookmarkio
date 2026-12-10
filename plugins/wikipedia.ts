import { z } from "zod";
import { blocks, definePlugin, mediaSrc, type Attachment, type Block, type ChipItem } from "bookmarkio";

export type Meta = {
  lang: string;
  description?: string;
  extract: string; // the lead section as plain text
  disambiguation: boolean;
  coordinates?: { lat: number; lon: number };
};

// Canonical names, which every language's wiki also accepts; localized ones are caught by the summary's namespace.
const NAMESPACE = /^(?:special|media|file|image|talk|user|wikipedia|project|template|help|category|portal|draft|module|mediawiki|timedtext|[\w ]+ talk):/i;

const image = z.object({
  source: z.string().url(),
  width: z.number().optional(),
  height: z.number().optional(),
});
const summary = z.object({
  type: z.string(),
  title: z.string(),
  namespace: z.object({ id: z.number() }),
  titles: z.object({ canonical: z.string() }),
  description: z.string().optional(),
  extract: z.string().optional(),
  thumbnail: image.optional(),
  originalimage: image.optional(),
  coordinates: z.object({ lat: z.number(), lon: z.number() }).optional(),
});
const extracts = z.object({ query: z.object({ pages: z.array(z.object({ extract: z.string().optional() })) }) });

/** Language and title (underscored, first letter upper as MediaWiki stores it) of an article link, else undefined. */
function article(url: URL) {
  const lang = url.hostname.match(/^([a-z][a-z-]*)\.(?:m\.)?wikipedia\.org$/)?.[1];
  const raw = url.pathname.startsWith("/wiki/") ? url.pathname.slice(6) : url.pathname.startsWith("/w/") ? url.searchParams.get("title") : null;
  if (!lang || lang === "www" || !raw) return;
  let title: string;
  try {
    title = decodeURIComponent(raw).replaceAll("_", " ").trim();
  } catch {
    return;
  }
  if (!title || NAMESPACE.test(title)) return;
  return { lang, title: (title[0]!.toUpperCase() + title.slice(1)).replaceAll(" ", "_") };
}

const link = (lang: string, title: string) => `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title)}`;

export default definePlugin<Meta>({
  id: "wikipedia",
  name: "Wikipedia",
  site: "https://wikipedia.org",
  match(url) {
    const a = article(url);
    return a ? { externalId: `${a.lang}:${a.title}`, url: link(a.lang, a.title) } : undefined;
  },
  async read(url, ctx) {
    const a = article(url);
    if (!a) return;
    const api = `https://${a.lang}.wikipedia.org`;
    const [s, lead] = await Promise.allSettled([
      ctx.json(`${api}/api/rest_v1/page/summary/${encodeURIComponent(a.title)}`, summary),
      ctx
        .json(
          `${api}/w/api.php?action=query&prop=extracts&explaintext=1&exsectionformat=plain&exintro=1&redirects=1&format=json&formatversion=2&titles=${encodeURIComponent(a.title)}`,
          extracts,
        )
        .then((j) => j.query.pages[0]?.extract),
    ]);
    if (s.status === "rejected") {
      const page = await ctx.page();
      const extract = page.description ?? "";
      const archive = page.extractArticle?.();
      return {
        externalId: `${a.lang}:${a.title}`,
        url: link(a.lang, a.title),
        title: page.title,
        text: extract,
        site: { name: "Wikipedia" },
        article: archive?.article,
        attachments: [
          ...(page.image ? [{ type: "image" as const, url: page.image }] : []),
          ...(archive?.attachments?.filter((att) => att.url !== page.image) ?? []),
        ],
        meta: { lang: a.lang, extract, disambiguation: false },
      };
    }
    const d = s.value;
    if (d.namespace.id !== 0) return;
    const extract = (lead.status === "fulfilled" && lead.value?.trim()) || d.extract || "";
    const picture = d.originalimage ?? d.thumbnail;
    const page = d.type !== "disambiguation" ? await ctx.page().catch(() => undefined) : undefined;
    const archive = page?.extractArticle?.();
    const attachments: Attachment[] = [
      ...(picture ? [{ type: "image" as const, url: picture.source, width: picture.width, height: picture.height, alt: d.title }] : []),
      ...(archive?.attachments?.filter((att) => att.url !== picture?.source) ?? []),
    ];
    return {
      externalId: `${a.lang}:${d.titles.canonical}`,
      url: link(a.lang, d.titles.canonical),
      title: d.title,
      text: [d.description, extract].filter(Boolean).join("\n\n"),
      site: { name: "Wikipedia" },
      article: archive?.article,
      attachments,
      meta: { lang: a.lang, description: d.description, extract, disambiguation: d.type === "disambiguation", coordinates: d.coordinates },
    };
  },
  render(b, view) {
    const m = b.meta;
    const picture = b.attachments.find((a) => a.type === "image");
    const titleChips: ChipItem[] = [
      ...(m.disambiguation ? [{ label: "Disambiguation" }] : []),
      ...(m.lang && m.lang !== "en" ? [{ label: m.lang.toUpperCase(), mono: true }] : []),
    ];
    const title: Block = {
      kind: "title",
      text: b.title ?? b.externalId,
      chips: titleChips.length > 0 ? titleChips : undefined,
    };
    const description: Block | false = m.description ? { kind: "text", content: m.description, tone: "muted" } : false;

    if (view === "card") {
      return {
        layout: picture ? "media-aside" : undefined,
        blocks: blocks(
          picture && {
            kind: "media",
            items: [{
              type: "image",
              src: mediaSrc(picture),
              width: picture.width ?? 96,
              height: picture.height ?? 96,
              aspect: 1,
              alt: picture.alt ?? b.title ?? "",
            }],
          },
          title,
          description,
          m.extract && { kind: "text", content: m.extract, clamp: 3, lang: m.lang },
        ),
      };
    }

    const paragraphs: Block[] = (m.extract ?? "")
      .split(/\n+/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((content) => ({ kind: "text", content, lang: m.lang }));
    const host = URL.parse(b.url)?.hostname ?? "wikipedia.org";
    return {
      blocks: blocks(
        picture && {
          kind: "media",
          items: [{
            type: "image",
            src: mediaSrc(picture),
            width: picture.width,
            height: picture.height,
            fit: "contain",
            alt: picture.alt ?? b.title ?? "",
          }],
        },
        title,
        description,
        ...paragraphs,
        m.coordinates && {
          kind: "facts",
          items: [{
            icon: "pin",
            label: `${m.coordinates.lat.toFixed(4)}, ${m.coordinates.lon.toFixed(4)}`,
            url: `https://www.openstreetmap.org/?mlat=${m.coordinates.lat}&mlon=${m.coordinates.lon}#map=12/${m.coordinates.lat}/${m.coordinates.lon}`,
          }],
        },
        { kind: "metrics", items: [{ icon: "globe", label: host, url: b.url }] },
      ),
    };
  },
});
