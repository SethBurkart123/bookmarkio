import { blocks, decodeHtml, definePlugin, type Item, type MetricItem } from "bookmarkio";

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

const plain = (s: string) => decodeHtml(s.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

function extractDoi(url: URL): string | undefined {
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return undefined;
  }
  const doi = (url.hostname + pathname).match(LINK)?.[1]?.toLowerCase();
  if (!doi || doi.startsWith("10.48550/arxiv.")) return undefined;
  return doi;
}

/** A Crossref work as an Item; undefined when it has no title. */
export function parse(w: Work, id: string, url: string): Item<Meta> | undefined {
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
  return {
    externalId: id,
    url,
    title,
    author: authors[0],
    creator: authors[0] ? { name: authors[0] } : undefined,
    site: { name: "DOI" },
    createdAt,
    text: [title, authors.join(", "), meta.venue, meta.abstract].filter(Boolean).join("\n"),
    meta,
  };
}

/** Papers and other works by DOI, read from Crossref's public API. */
export default definePlugin<Meta>({
  id: "doi",
  name: "Papers (DOI)",
  site: "https://doi.org",
  match(url) {
    const doi = extractDoi(url);
    return doi ? { externalId: doi, url: `https://doi.org/${doi}` } : undefined;
  },
  async read(url, ctx) {
    const doi = extractDoi(url);
    if (!doi) return undefined;
    const link = `https://doi.org/${doi}`;
    try {
      const data = await ctx.json<{ message: Work }>(`https://api.crossref.org/works/${encodeURIComponent(doi)}`);
      const item = parse(data.message, doi, link);
      if (item) return item;
    } catch {}
    const page = await ctx.page();
    return ctx.fallback<Meta>({
      externalId: doi,
      url: link,
      site: { name: "DOI" },
      attachments: [],
      meta: { authors: [], abstract: page.description ?? "" },
    });
  },
  render(b, view) {
    const m = b.meta;
    const list = m.authors ?? [];
    const extra = list.length - 3;
    const authors = view === "card" && extra > 0 ? `${list.slice(0, 3).join(", ")} +${extra}` : list.join(", ");
    const metrics: MetricItem[] = [
      ...(m.venue ? [{ icon: "book" as const, label: m.venue }] : []),
      ...(m.citations !== undefined ? [{ icon: "quote" as const, value: m.citations, label: "citations" }] : []),
    ];
    return {
      blocks: blocks(
        m.type && { kind: "chips", items: [{ label: m.type }] },
        { kind: "title", text: b.title ?? b.externalId, suffix: m.year ? String(m.year) : undefined },
        authors && { kind: "text", content: authors, tone: "muted" },
        m.abstract && { kind: "text", content: m.abstract, clamp: view === "card" ? 3 : undefined },
        metrics.length > 0 && { kind: "metrics", items: metrics },
      ),
    };
  },
});
