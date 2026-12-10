import { blocks, definePlugin, type Item, type MetricItem } from "bookmarkio";

export type Meta = { authors: string[]; journal?: string; year?: string; doi?: string };

type Summary = {
  title?: string;
  authors?: { name: string }[];
  fulljournalname?: string;
  pubdate?: string;
  articleids?: { idtype: string; value: string }[];
};

const LINK = /^pubmed\.ncbi\.nlm\.nih\.gov\/(\d+)\/?$/;

export function parse(s: Summary | undefined, id: string, url: string): Item<Meta> | undefined {
  if (!s?.title) return undefined;
  const authors = (s.authors ?? []).map((a) => a.name);
  const meta: Meta = {
    authors,
    journal: s.fulljournalname,
    year: s.pubdate?.match(/\d{4}/)?.[0],
    doi: s.articleids?.find((a) => a.idtype === "doi")?.value,
  };
  return {
    externalId: id,
    url,
    title: s.title,
    author: authors[0],
    creator: authors[0] ? { name: authors[0] } : undefined,
    site: { name: "PubMed" },
    text: [s.title, authors.join(", "), s.fulljournalname].filter(Boolean).join("\n"),
    meta,
  };
}

/** PubMed articles read from NCBI's public E-utilities summary. */
export default definePlugin<Meta>({
  id: "pubmed",
  name: "PubMed",
  site: "https://pubmed.ncbi.nlm.nih.gov",
  match(url) {
    const id = (url.hostname + url.pathname).match(LINK)?.[1];
    return id ? { externalId: id, url: `https://pubmed.ncbi.nlm.nih.gov/${id}/` } : undefined;
  },
  async read(url, ctx) {
    const id = (url.hostname + url.pathname).match(LINK)?.[1];
    if (!id) return undefined;
    const canonical = `https://pubmed.ncbi.nlm.nih.gov/${id}/`;
    try {
      const data = await ctx.json<{ result?: Record<string, Summary> }>(
        `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&retmode=json&id=${id}`,
      );
      const item = parse(data.result?.[id], id, canonical);
      if (item) return item;
    } catch {}
    return ctx.fallback<Meta>({
      externalId: id,
      url: canonical,
      site: { name: "PubMed" },
      attachments: [],
      meta: { authors: [] },
    });
  },
  render(b, view) {
    const m = b.meta;
    const list = m.authors ?? [];
    const extra = list.length - 3;
    const authors = view === "card" && extra > 0 ? `${list.slice(0, 3).join(", ")} +${extra}` : list.join(", ");
    const metrics: MetricItem[] = [
      ...(m.journal ? [{ icon: "book" as const, label: m.journal }] : []),
      ...(m.year ? [{ icon: "calendar" as const, label: m.year }] : []),
      ...(m.doi ? [{ icon: "link" as const, label: m.doi, url: `https://doi.org/${m.doi}` }] : []),
    ];
    return {
      blocks: blocks(
        { kind: "title", text: b.title ?? b.externalId, suffix: m.year },
        authors && { kind: "text", content: authors, tone: "muted" },
        metrics.length > 0 && { kind: "metrics", items: metrics },
      ),
    };
  },
});
