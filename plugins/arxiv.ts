import { html, type Item, type LinkMeta, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

export type Meta = {
  authors: string[];
  abstract: string;
  categories: string[]; // primary first
  version?: number;
  updatedAt?: string;
  comment?: string;
  journal?: string;
  doi?: string;
};

// New ids (2401.01234) and old ones (cs/0101001, math.AG/0101001); the version suffix is dropped.
const LINK = /^(?:(?:www\.)?arxiv\.org\/(?:abs|pdf|html)|(?:www\.)?alphaxiv\.org\/(?:abs|overview|pdf)|huggingface\.co\/papers)\/(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?(?:\.pdf)?\/?$/;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const clean = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => ENTITIES[e]!).replace(/\s+/g, " ").trim();
const all = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => clean(m[1]!));
const one = (xml: string, tag: string) => all(xml, tag)[0] || undefined;
const terms = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag} term="([^"]+)"`, "g"))].map((m) => clean(m[1]!));

/** The paper's entry in the Atom feed of export.arxiv.org; undefined when the API has no such paper. */
export function parse(xml: string, id: string, url: string): Item | undefined {
  const entry = xml.match(/<entry>([\s\S]*?)<\/entry>/)?.[1];
  const title = entry && one(entry, "title");
  if (!entry || !title || title === "Error") return undefined;
  const authors = all(entry, "name");
  const abstract = one(entry, "summary") ?? "";
  const primary = terms(entry, "arxiv:primary_category")[0];
  const meta: Meta = {
    authors,
    abstract,
    categories: [...new Set([primary, ...terms(entry, "category")].filter((c) => c !== undefined))],
    version: Number(one(entry, "id")?.match(/v(\d+)$/)?.[1]) || undefined,
    updatedAt: one(entry, "updated"),
    comment: one(entry, "arxiv:comment"),
    journal: one(entry, "arxiv:journal_ref"),
    doi: one(entry, "arxiv:doi"),
  };
  return { externalId: id, url, title, author: authors[0], createdAt: one(entry, "published"), text: [title, authors.join(", "), abstract].join("\n"), meta };
}

const fallback = (id: string, url: string, page: LinkMeta): Item => ({
  externalId: id,
  url,
  title: page.title,
  text: page.description ?? "",
  meta: { authors: [], abstract: page.description ?? "", categories: [] } satisfies Meta,
});

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const date = (iso?: string) => iso && html`<time datetime="${iso}">${day.format(new Date(iso))}</time>`;

const ICONS = {
  pdf: ["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z", "M14 2v4a2 2 0 0 0 2 2h4", "M12 18v-6", "m9 15 3 3 3-3"],
  abs: ["M15 3h6v6", "M10 14 21 3", "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"],
  version: ["M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5", "M12 7v5l4 2"],
  comment: ["M7.9 20A9 9 0 1 0 4 16.1L2 22Z"],
  journal: ["M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"],
  doi: ["M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71", "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"],
};
const icon = (name: keyof typeof ICONS) => html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;

/** arXiv papers from their abstract, PDF or HTML page, or the same paper on alphaXiv or Hugging Face, read from arXiv's public API. */
export default {
  id: "arxiv",
  name: "arXiv",
  site: "https://arxiv.org",
  async fromUrl(url, page) {
    const id = (url.hostname + url.pathname).match(LINK)?.[1];
    if (!id) return undefined;
    const abs = `https://arxiv.org/abs/${id}`;
    try {
      const res = await fetchPublic(`https://export.arxiv.org/api/query?id_list=${id}`, { headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8000) });
      if (res.ok) return parse(await res.text(), id, abs) ?? fallback(id, abs, page);
    } catch {}
    return fallback(id, abs, page);
  },
  css: `
.arxiv-paper > * + * { margin-top: 8px; }
.plugin-body[data-view="detail"] .arxiv-paper > * + * { margin-top: 12px; }
.arxiv-head { display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; }
.arxiv-chip { padding: 0 8px; border-radius: 6px; background: var(--muted); color: var(--muted-foreground); font-size: 12px; line-height: 20px; font-variant-numeric: tabular-nums; }
.plugin-body .arxiv-chip:first-child { color: var(--foreground); }
.arxiv-head time { margin-inline-start: auto; }
.plugin-body .arxiv-title { font-size: 15px; font-weight: 500; }
.plugin-body[data-view="detail"] .arxiv-title { font-size: 18px; font-weight: 600; }
.plugin-body[data-view="card"] .arxiv-title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.plugin-body[data-view="card"] .arxiv-paper .text { -webkit-line-clamp: 3; }
.arxiv-facts { display: grid; gap: 4px; }
.arxiv-facts > * { display: flex; gap: 8px; align-items: baseline; }
.arxiv-facts .icon { position: relative; top: 3px; }
.plugin-body .arxiv-paper .metrics a { display: inline-flex; align-items: center; gap: 4px; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const extra = m.authors.length - 3;
    const authors = view === "card" && extra > 0 ? `${m.authors.slice(0, 3).join(", ")} +${extra}` : m.authors.join(", ");
    const head = html`<p class="meta arxiv-head">
      ${(view === "card" ? m.categories.slice(0, 1) : m.categories).map((c) => html`<span class="arxiv-chip">${c}</span>`)}${date(b.createdAt)}
    </p>`;
    const top = html`${head}<h3 class="arxiv-title" dir="auto">${b.title}</h3>${authors && html`<p class="meta">${authors}</p>`}`;
    const abstract = m.abstract && html`<p class="text" dir="auto">${m.abstract}</p>`;
    const metrics = html`<p class="metrics">
      <a href="${b.url.replace("/abs/", "/pdf/")}">${icon("pdf")}PDF</a>
      <a href="${b.url}">${icon("abs")}arXiv</a>
      ${m.version && html`<span>${icon("version")}<b>v${m.version}</b>${date(m.updatedAt)}</span>`}
    </p>`;
    if (view === "card") return html`<article class="arxiv-paper">${top}${abstract}${metrics}</article>`;
    const facts = [
      m.comment && html`<p>${icon("comment")}<span>${m.comment}</span></p>`,
      m.journal && html`<p>${icon("journal")}<span>${m.journal}</span></p>`,
      m.doi && html`<p>${icon("doi")}<a href="https://doi.org/${m.doi}">${m.doi}</a></p>`,
    ].filter(Boolean);
    return html`<article class="arxiv-paper">
      ${top}${abstract}
      ${facts.length > 0 && html`<div class="meta arxiv-facts">${facts}</div>`}
      ${metrics}
    </article>`;
  },
} satisfies Plugin;
