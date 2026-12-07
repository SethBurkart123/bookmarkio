import { html, type Item, type LinkMeta, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

export type Meta = {
  authors: string[];
  abstract: string;
  venue?: string;
  year?: number;
  type?: string;
  citations?: number;
};

// arXiv DOIs (10.48550/arXiv.*) belong to the arXiv plugin.
const LINK = /^(?:dx\.)?doi\.org\/(10\.\d{4,9}\/.+)$/i;

type Work = {
  title?: string[];
  author?: { given?: string; family?: string; name?: string }[];
  "container-title"?: string[];
  issued?: { "date-parts"?: (number | null)[][] };
  type?: string;
  "is-referenced-by-count"?: number;
  abstract?: string;
};

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const plain = (s: string) => s.replace(/<[^>]*>/g, " ").replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => ENTITIES[e]!).replace(/\s+/g, " ").trim();

/** A Crossref work as an Item; undefined when it has no title. */
export function parse(w: Work, id: string, url: string): Item | undefined {
  const title = w.title?.[0] && plain(w.title[0]);
  if (!title) return undefined;
  const authors = (w.author ?? []).map((a) => a.name ?? [a.given, a.family].filter(Boolean).join(" ")).filter(Boolean);
  const parts = w.issued?.["date-parts"]?.[0];
  const meta: Meta = {
    authors,
    abstract: plain((w.abstract ?? "").replace(/<jats:title>[\s\S]*?<\/jats:title>/, "")),
    venue: w["container-title"]?.[0],
    year: parts?.[0] ?? undefined,
    type: w.type?.replace(/-/g, " "),
    citations: w["is-referenced-by-count"],
  };
  const createdAt = parts?.[0] ? new Date(Date.UTC(parts[0], (parts[1] ?? 1) - 1, parts[2] ?? 1)).toISOString() : undefined;
  return { externalId: id, url, title, author: authors[0], createdAt, text: [title, authors.join(", "), meta.venue, meta.abstract].filter(Boolean).join("\n"), meta };
}

const fallback = (id: string, url: string, page: LinkMeta): Item => ({
  externalId: id,
  url,
  title: page.title,
  text: page.description ?? "",
  meta: { authors: [], abstract: page.description ?? "" } satisfies Meta,
});

const ICONS = {
  cited: ["M16 3h5v5", "M21 3l-7 7", "M3 21l7-7", "M8 21H3v-5"],
  journal: ["M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"],
};
const icon = (name: keyof typeof ICONS) => html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;

/** Papers and other works by DOI, read from Crossref's public API. */
export default {
  id: "doi",
  name: "Papers (DOI)",
  site: "https://doi.org",
  async fromUrl(url, page) {
    const doi = (url.hostname + decodeURIComponent(url.pathname)).match(LINK)?.[1]?.toLowerCase();
    if (!doi || doi.startsWith("10.48550/arxiv.")) return undefined;
    const link = `https://doi.org/${doi}`;
    try {
      const res = await fetchPublic(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, { headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8000) });
      if (res.ok) return parse(((await res.json()) as { message: Work }).message, doi, link) ?? fallback(doi, link, page);
    } catch {}
    return fallback(doi, link, page);
  },
  css: `
.doi-paper > * + * { margin-top: 8px; }
.plugin-body[data-view="detail"] .doi-paper > * + * { margin-top: 12px; }
.doi-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.doi-chip { padding: 0 8px; border-radius: 6px; background: var(--muted); color: var(--muted-foreground); font-size: 12px; line-height: 20px; text-transform: capitalize; }
.doi-head .doi-year { margin-inline-start: auto; font-variant-numeric: tabular-nums; }
.plugin-body .doi-title { font-size: 15px; font-weight: 500; }
.plugin-body[data-view="detail"] .doi-title { font-size: 18px; font-weight: 600; }
.plugin-body[data-view="card"] .doi-title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.plugin-body[data-view="card"] .doi-paper .text { -webkit-line-clamp: 3; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const extra = m.authors.length - 3;
    const authors = view === "card" && extra > 0 ? `${m.authors.slice(0, 3).join(", ")} +${extra}` : m.authors.join(", ");
    return html`<article class="doi-paper">
      <p class="meta doi-head">${m.type && html`<span class="doi-chip">${m.type}</span>`}${m.year && html`<span class="doi-year">${m.year}</span>`}</p>
      <h3 class="doi-title" dir="auto">${b.title}</h3>
      ${authors && html`<p class="meta">${authors}</p>`}
      ${m.abstract && html`<p class="text" dir="auto">${m.abstract}</p>`}
      <p class="metrics">
        ${m.venue && html`<span>${icon("journal")}${m.venue}</span>`}
        ${m.citations !== undefined && html`<span>${icon("cited")}<b>${m.citations}</b></span>`}
      </p>
    </article>`;
  },
} satisfies Plugin;
