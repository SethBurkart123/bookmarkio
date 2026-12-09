import { z } from "zod";
import { html, mediaSrc, type Item, type LinkMeta, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

export type Meta = {
  lang: string;
  description?: string;
  extract: string; // the lead section as plain text
  disambiguation: boolean;
  coordinates?: { lat: number; lon: number };
};

// Canonical names, which every language's wiki also accepts; localized ones are caught by the summary's namespace.
const NAMESPACE = /^(?:special|media|file|image|talk|user|wikipedia|project|template|help|category|portal|draft|module|mediawiki|timedtext|[\w ]+ talk):/i;

const image = z.object({ source: z.string().url() });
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

const get = (href: string) =>
  fetchPublic(href, { headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8000) })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Wikipedia returned HTTP ${r.status}`))));

const link = (lang: string, title: string) => `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title)}`;

async function fromUrl(url: URL, page: LinkMeta): Promise<Item | undefined> {
  const a = article(url);
  if (!a) return;
  const api = `https://${a.lang}.wikipedia.org`;
  const [s, lead] = await Promise.allSettled([
    get(`${api}/api/rest_v1/page/summary/${encodeURIComponent(a.title)}`).then((j) => summary.parse(j)),
    get(`${api}/w/api.php?action=query&prop=extracts&explaintext=1&exsectionformat=plain&exintro=1&redirects=1&format=json&formatversion=2&titles=${encodeURIComponent(a.title)}`)
      .then((j) => extracts.parse(j).query.pages[0]?.extract),
  ]);
  if (s.status === "rejected") {
    const extract = page.description ?? "";
    const archive = page.extractArticle?.();
    return {
      externalId: `${a.lang}:${a.title}`, url: link(a.lang, a.title), title: page.title, text: extract,
      article: archive?.article,
      attachments: [...page.image ? [{ type: "image" as const, url: page.image }] : [], ...archive?.attachments?.filter(a => a.url !== page.image) ?? []],
      meta: { lang: a.lang, extract, disambiguation: false } satisfies Meta,
    };
  }
  const d = s.value;
  if (d.namespace.id !== 0) return;
  const extract = (lead.status === "fulfilled" && lead.value?.trim()) || d.extract || "";
  const picture = d.originalimage ?? d.thumbnail;
  const archive = d.type !== "disambiguation" ? page.extractArticle?.() : undefined;
  return {
    externalId: `${a.lang}:${d.titles.canonical}`,
    url: link(a.lang, d.titles.canonical),
    title: d.title,
    text: [d.description, extract].filter(Boolean).join("\n\n"),
    article: archive?.article,
    attachments: [...picture ? [{ type: "image" as const, url: picture.source }] : [], ...archive?.attachments?.filter(a => a.url !== picture?.source) ?? []],
    meta: { lang: a.lang, description: d.description, extract, disambiguation: d.type === "disambiguation", coordinates: d.coordinates } satisfies Meta,
  };
}

// Lucide "signpost": a disambiguation page points elsewhere.
const signpost = html`<svg class="icon wikipedia-cue" viewBox="0 0 24 24" role="img" aria-label="Disambiguation"><path d="M12 13v8" /><path d="M12 3v3" /><path d="M18 6a2 2 0 0 1 1.387.56l2.307 2.22a1 1 0 0 1 0 1.44l-2.307 2.22A2 2 0 0 1 18 13H6a2 2 0 0 1-1.387-.56l-2.306-2.22a1 1 0 0 1 0-1.44l2.306-2.22A2 2 0 0 1 6 6z" /></svg>`;

export default {
  id: "wikipedia",
  name: "Wikipedia",
  site: "https://wikipedia.org",
  fromUrl,
  css: `
.plugin-body .wikipedia-card { display: flex; gap: 16px; align-items: flex-start; }
.wikipedia-card > div { flex: 1; min-width: 0; }
.wikipedia-card > div:only-child { padding-inline-end: var(--row-actions, 0px); }
.wikipedia-card > div > * + * { margin-top: 4px; }
.plugin-body[data-view="card"] .wikipedia-card img:not(.avatar) { width: 96px; height: 96px; flex: none; }
.plugin-body .wikipedia-title { display: flex; align-items: center; gap: 8px; font-size: 15px; font-weight: 600; font-family: var(--font-serif, Georgia, serif); }
.wikipedia-title > span:first-child { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.plugin-body .wikipedia-cue { color: var(--muted-foreground); }
.wikipedia-lang { flex: none; padding: 0 6px; border: 1px solid var(--border); border-radius: 6px; color: var(--muted-foreground); font-size: 11px; font-weight: 500; font-family: var(--font-mono); line-height: 18px; text-transform: uppercase; }
.plugin-body .wikipedia-extract { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.wikipedia-detail > * + * { margin-top: 12px; }
.plugin-body .wikipedia-detail img { max-height: 420px; object-fit: contain; background: var(--muted); }
.plugin-body[data-view="detail"] .wikipedia-title { font-size: 22px; }
.plugin-body[data-view="detail"] .wikipedia-title > span:first-child { white-space: normal; }
.wikipedia-prose { max-width: 68ch; line-height: 1.6; }
.wikipedia-prose > * + * { margin-top: 0.75em; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const picture = b.attachments.find((a) => a.type === "image");
    const title = html`<h3 class="wikipedia-title" dir="auto"><span>${b.title}</span>${m.disambiguation && signpost}${m.lang !== "en" && html`<span class="wikipedia-lang" lang="${m.lang}">${m.lang}</span>`}</h3>`;
    const description = m.description && html`<p class="meta" dir="auto">${m.description}</p>`;
    if (view === "card")
      return html`<article class="wikipedia-card">
        <div>${title}${description}${m.extract && html`<p class="wikipedia-extract" dir="auto">${m.extract}</p>`}</div>
        ${picture && html`<img src="${mediaSrc(picture)}" alt="" width="96" height="96" loading="lazy" />`}
      </article>`;
    return html`<article class="wikipedia-detail" lang="${m.lang}">
      ${picture && html`<img src="${mediaSrc(picture)}" alt="" loading="lazy" />`}
      ${title}${description}
      <div class="wikipedia-prose" dir="auto">${m.extract.split(/\n+/).map((p) => p.trim() && html`<p>${p}</p>`)}</div>
      <p><a href="${b.url}" target="_blank" rel="noreferrer">${new URL(b.url).hostname}</a></p>
    </article>`;
  },
} satisfies Plugin;
