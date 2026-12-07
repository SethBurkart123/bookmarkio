import { html, type Item, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

export type Meta = {
  version?: string;
  description?: string;
  downloads?: number;
  license?: string;
  updatedAt?: string;
  repository?: string;
};

type Api = { name: string; version: string; info: string | null; downloads: number; licenses: string[] | null; version_created_at: string; homepage_uri: string | null; source_code_uri: string | null };

const page = (name: string) => `https://rubygems.org/gems/${name}`;
const full = new Intl.NumberFormat();
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

async function read(name: string): Promise<Item> {
  const res = await fetchPublic(`https://rubygems.org/api/v1/gems/${encodeURIComponent(name)}.json`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`rubygems.org returned HTTP ${res.status}`);
  const g = (await res.json()) as Api;
  const meta: Meta = {
    version: g.version, description: g.info?.trim() || undefined, downloads: g.downloads,
    license: g.licenses?.join(", ") || undefined, updatedAt: g.version_created_at,
    repository: g.source_code_uri ?? g.homepage_uri ?? undefined,
  };
  return { externalId: g.name, url: page(g.name), title: g.name, createdAt: g.version_created_at, text: [g.name, meta.description].filter(Boolean).join("\n"), attachments: [], meta };
}

export default {
  id: "rubygems",
  name: "RubyGems",
  site: "https://rubygems.org",
  async fromUrl(url, p) {
    const name = url.hostname === "rubygems.org" ? /^\/gems\/([\w.-]+)(?:\/versions\/[^/]+)?\/?$/.exec(url.pathname)?.[1] : undefined;
    if (!name) return;
    try {
      return await read(name);
    } catch {
      const meta: Meta = { description: p.description };
      return { externalId: name, url: page(name), title: name, text: p.description ?? name, meta };
    }
  },
  css: `
.rubygems-post > * + * { margin-top: 8px; }
.plugin-body .rubygems-title { font-size: 15px; font-weight: 600; }
.plugin-body .rubygems-title small { margin-inline-start: 6px; color: var(--muted-foreground); font-weight: 400; font-variant-numeric: tabular-nums; }
.plugin-body[data-view="card"] .rubygems-text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; font-size: 14px; }
.plugin-body .rubygems-cmd { overflow-x: auto; padding: 6px 12px; border-radius: 8px; background: var(--muted); font-family: var(--font-mono, ui-monospace, monospace); font-size: 13px; white-space: pre; }
.plugin-body .metrics a { color: inherit; }
`,
  render(b) {
    const m = b.meta as Meta;
    return html`<article class="rubygems-post">
      <h3 class="rubygems-title">${b.title}${m.version && html`<small>${m.version}</small>`}</h3>
      ${m.description && html`<p class="rubygems-text" dir="auto">${m.description}</p>`}
      <pre class="rubygems-cmd">gem install ${b.title}</pre>
      <footer class="metrics">
        ${m.downloads != null && html`<span title="downloads"><b>${full.format(m.downloads)}</b></span>`}
        ${m.license && html`<span>${m.license}</span>`}
        ${m.updatedAt && html`<span><time datetime="${m.updatedAt}">${day.format(new Date(m.updatedAt))}</time></span>`}
        ${m.repository && html`<a href="${m.repository}">${URL.parse(m.repository)?.pathname.slice(1) || m.repository}</a>`}
      </footer>
    </article>`;
  },
} satisfies Plugin;
