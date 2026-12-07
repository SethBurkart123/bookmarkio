import { html, type Item, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

export type Meta = {
  version?: string;
  description?: string;
  downloads?: number;
  license?: string;
  updatedAt?: string;
  tags: string[]; // keywords then categories
  repository?: string;
};

type Api = {
  crate: { name: string; description: string | null; newest_version: string; max_stable_version: string | null; downloads: number; updated_at: string; created_at: string; repository: string | null; keywords: string[] | null; categories: string[] | null };
  versions?: { num: string; license: string | null }[];
};

const page = (name: string) => `https://crates.io/crates/${name}`;
const full = new Intl.NumberFormat();
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

async function read(name: string): Promise<Item> {
  const res = await fetchPublic(`https://crates.io/api/v1/crates/${encodeURIComponent(name)}`, { headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`crates.io returned HTTP ${res.status}`);
  const { crate: c, versions } = (await res.json()) as Api;
  const version = c.max_stable_version ?? c.newest_version;
  const meta: Meta = {
    version, description: c.description?.trim() || undefined, downloads: c.downloads,
    license: versions?.find((v) => v.num === version)?.license ?? undefined, updatedAt: c.updated_at,
    tags: [...(c.keywords ?? []), ...(c.categories ?? [])], repository: c.repository ?? undefined,
  };
  return { externalId: c.name, url: page(c.name), title: c.name, createdAt: c.created_at, text: [c.name, meta.description, ...meta.tags].filter(Boolean).join("\n"), attachments: [], meta };
}

export default {
  id: "crates",
  name: "crates.io",
  site: "https://crates.io",
  async fromUrl(url, p) {
    const name = url.hostname === "crates.io" ? /^\/crates\/([\w-]+)(?:\/[^/]+)?\/?$/.exec(url.pathname)?.[1] : undefined;
    if (!name) return;
    try {
      return await read(name);
    } catch {
      const meta: Meta = { description: p.description, tags: [] };
      return { externalId: name, url: page(name), title: name, text: p.description ?? name, meta };
    }
  },
  css: `
.crates-post > * + * { margin-top: 8px; }
.plugin-body .crates-title { font-size: 15px; font-weight: 600; }
.plugin-body .crates-title small { margin-inline-start: 6px; color: var(--muted-foreground); font-weight: 400; font-variant-numeric: tabular-nums; }
.plugin-body[data-view="card"] .crates-text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; font-size: 14px; }
.plugin-body .crates-cmd { overflow-x: auto; padding: 6px 12px; border-radius: 8px; background: var(--muted); font-family: var(--font-mono, ui-monospace, monospace); font-size: 13px; white-space: pre; }
.crates-tags { display: flex; flex-wrap: wrap; gap: 6px; padding: 0; list-style: none; }
.crates-tags li { padding: 1px 8px; border: 1px solid var(--border); border-radius: 999px; color: var(--muted-foreground); font-size: 12px; }
.plugin-body[data-view="card"] .crates-tags { max-height: 24px; overflow: hidden; }
.plugin-body .metrics a { color: inherit; }
`,
  render(b) {
    const m = b.meta as Meta;
    return html`<article class="crates-post">
      <h3 class="crates-title">${b.title}${m.version && html`<small>${m.version}</small>`}</h3>
      ${m.description && html`<p class="crates-text" dir="auto">${m.description}</p>`}
      <pre class="crates-cmd">cargo add ${b.title}</pre>
      ${m.tags.length > 0 && html`<ul class="crates-tags">${m.tags.map((t) => html`<li>${t}</li>`)}</ul>`}
      <footer class="metrics">
        ${m.downloads != null && html`<span title="downloads"><b>${full.format(m.downloads)}</b></span>`}
        ${m.license && html`<span>${m.license}</span>`}
        ${m.updatedAt && html`<span><time datetime="${m.updatedAt}">${day.format(new Date(m.updatedAt))}</time></span>`}
        ${m.repository && html`<a href="${m.repository}">${URL.parse(m.repository)?.pathname.slice(1) ?? m.repository}</a>`}
      </footer>
    </article>`;
  },
} satisfies Plugin;
