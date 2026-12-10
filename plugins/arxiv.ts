import { blocks, decodeHtml, definePlugin, formatDate, type FactItem, type Item, type MetricItem } from "bookmarkio";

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

const clean = (s: string) => decodeHtml(s).replace(/\s+/g, " ").trim();
const all = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => clean(m[1]!));
const one = (xml: string, tag: string) => all(xml, tag)[0] || undefined;
const terms = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<${tag} term="([^"]+)"`, "g"))].map((m) => clean(m[1]!));

/** The paper's entry in the Atom feed of export.arxiv.org; undefined when the API has no such paper. */
export function parse(xml: string, id: string, url: string): Item<Meta> | undefined {
  const entry = xml.match(/<entry>([\s\S]*?)<\/entry>/)?.[1];
  const title = entry && one(entry, "title");
  if (!entry || !title || title === "Error") return undefined;
  const authors = all(entry, "name");
  const abstract = one(entry, "summary") ?? "";
  const primary = terms(entry, "arxiv:primary_category")[0];
  const meta: Meta = {
    authors,
    abstract,
    categories: [...new Set([primary, ...terms(entry, "category")].filter((c): c is string => c !== undefined))],
    version: Number(one(entry, "id")?.match(/v(\d+)$/)?.[1]) || undefined,
    updatedAt: one(entry, "updated"),
    comment: one(entry, "arxiv:comment"),
    journal: one(entry, "arxiv:journal_ref"),
    doi: one(entry, "arxiv:doi"),
  };
  return {
    externalId: id,
    url,
    title,
    author: authors[0],
    creator: authors[0] ? { name: authors[0] } : undefined,
    site: { name: "arXiv" },
    createdAt: one(entry, "published"),
    text: [title, authors.join(", "), abstract].join("\n"),
    meta,
  };
}

/** arXiv papers from their abstract, PDF or HTML page, or the same paper on alphaXiv or Hugging Face, read from arXiv's public API. */
export default definePlugin<Meta>({
  id: "arxiv",
  name: "arXiv",
  site: "https://arxiv.org",
  match(url) {
    const id = (url.hostname + url.pathname).match(LINK)?.[1];
    return id ? { externalId: id, url: `https://arxiv.org/abs/${id}` } : undefined;
  },
  async read(url, ctx) {
    const id = (url.hostname + url.pathname).match(LINK)?.[1];
    if (!id) return undefined;
    const abs = `https://arxiv.org/abs/${id}`;
    try {
      const xml = await ctx.text(`https://export.arxiv.org/api/query?id_list=${id}`);
      const item = parse(xml, id, abs);
      if (item) return item;
    } catch {}
    const page = await ctx.page();
    return ctx.fallback<Meta>({
      externalId: id,
      url: abs,
      site: { name: "arXiv" },
      attachments: [],
      meta: { authors: [], abstract: page.description ?? "", categories: [] },
    });
  },
  render(b, view) {
    const m = b.meta;
    const list = m.authors ?? [];
    const extra = list.length - 3;
    const authors = view === "card" && extra > 0 ? `${list.slice(0, 3).join(", ")} +${extra}` : list.join(", ");
    const allCats = m.categories ?? [];
    const cats = view === "card" ? allCats.slice(0, 1) : allCats;
    const facts: FactItem[] = view === "detail"
      ? [
          ...(m.comment ? [{ icon: "reply" as const, label: m.comment }] : []),
          ...(m.journal ? [{ icon: "book" as const, label: m.journal }] : []),
          ...(m.doi ? [{ icon: "link" as const, label: m.doi, url: `https://doi.org/${m.doi}`, copy: m.doi }] : []),
        ]
      : [];
    const metrics: MetricItem[] = [
      { icon: "download", label: "PDF", url: b.url.replace("/abs/", "/pdf/") },
      { icon: "external-link", label: "arXiv", url: b.url },
      ...(m.version
        ? [{
            icon: "refresh" as const,
            value: m.updatedAt ? `v${m.version} · ${formatDate(m.updatedAt)}` : `v${m.version}`,
            label: "Version",
          }]
        : []),
      ...(b.createdAt ? [{ time: b.createdAt }] : []),
    ];
    return {
      blocks: blocks(
        cats.length > 0 && {
          kind: "chips",
          items: cats.map((c, i) => ({ label: c, mono: true, tone: i === 0 ? "blue" : undefined })),
          singleLine: view === "card",
        },
        { kind: "title", text: b.title ?? b.externalId },
        authors && { kind: "text", content: authors, tone: "muted" },
        m.abstract && { kind: "text", content: m.abstract, clamp: view === "card" ? 3 : undefined },
        facts.length > 0 && { kind: "facts", items: facts },
        { kind: "metrics", items: metrics },
      ),
    };
  },
});
