import { html, type Item, type LinkMeta, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

export type Meta = { authors: string[]; journal?: string; year?: string; doi?: string };

type Summary = { title?: string; authors?: { name: string }[]; fulljournalname?: string; pubdate?: string; articleids?: { idtype: string; value: string }[] };

const LINK = /^pubmed\.ncbi\.nlm\.nih\.gov\/(\d+)\/?$/;

export function parse(s: Summary | undefined, id: string, url: string): Item | undefined {
  if (!s?.title) return undefined;
  const authors = (s.authors ?? []).map((a) => a.name);
  const meta: Meta = { authors, journal: s.fulljournalname, year: s.pubdate?.match(/\d{4}/)?.[0], doi: s.articleids?.find((a) => a.idtype === "doi")?.value };
  return { externalId: id, url, title: s.title, author: authors[0], text: [s.title, authors.join(", "), s.fulljournalname].join("\n"), meta };
}

const fallback = (id: string, url: string, page: LinkMeta): Item => ({ externalId: id, url, title: page.title, text: page.description ?? "", meta: { authors: [] } satisfies Meta });

/** PubMed articles read from NCBI's public E-utilities summary. */
export default {
  id: "pubmed",
  name: "PubMed",
  site: "https://pubmed.ncbi.nlm.nih.gov",
  async fromUrl(url, page) {
    const id = (url.hostname + url.pathname).match(LINK)?.[1];
    if (!id) return undefined;
    const canonical = `https://pubmed.ncbi.nlm.nih.gov/${id}/`;
    try {
      const res = await fetchPublic(`https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&retmode=json&id=${id}`, { headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8000) });
      if (res.ok) return parse((await res.json()).result?.[id], id, canonical) ?? fallback(id, canonical, page);
    } catch {}
    return fallback(id, canonical, page);
  },
  css: `
.pubmed-paper > * + * { margin-top: 8px; }
.plugin-body .pubmed-title { font-size: 15px; font-weight: 500; }
.plugin-body[data-view="detail"] .pubmed-title { font-size: 18px; font-weight: 600; }
.plugin-body[data-view="card"] .pubmed-title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const extra = m.authors.length - 3;
    const authors = view === "card" && extra > 0 ? `${m.authors.slice(0, 3).join(", ")} +${extra}` : m.authors.join(", ");
    const source = [m.journal, m.year].filter(Boolean).join(" ");
    return html`<article class="pubmed-paper">
      <h3 class="pubmed-title" dir="auto">${b.title}</h3>
      ${authors && html`<p class="meta">${authors}</p>`}
      ${source && html`<p class="meta">${source}</p>`}
      ${m.doi && html`<p class="meta"><a href="https://doi.org/${m.doi}">${m.doi}</a></p>`}
    </article>`;
  },
} satisfies Plugin;
