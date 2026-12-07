import { html, type Item, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

export type Meta = {
  description?: string;
  downloads?: number;
  monthly?: number;
  stars?: number;
  language?: string;
  repository?: string;
};

type Api = {
  package: { name: string; description: string | null; time: string; repository: string | null; downloads: { total: number; monthly: number }; favers: number; github_stars?: number; language: string | null };
};

const page = (name: string) => `https://packagist.org/packages/${name}`;
const full = new Intl.NumberFormat();

async function read(name: string): Promise<Item> {
  const res = await fetchPublic(`${page(name)}.json`, { headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`packagist.org returned HTTP ${res.status}`);
  const { package: p } = (await res.json()) as Api;
  const meta: Meta = {
    description: p.description?.trim() || undefined, downloads: p.downloads.total, monthly: p.downloads.monthly,
    stars: p.github_stars ?? p.favers, language: p.language ?? undefined, repository: p.repository ?? undefined,
  };
  return { externalId: p.name, url: page(p.name), title: p.name, createdAt: p.time, text: [p.name, meta.description].filter(Boolean).join("\n"), attachments: [], meta };
}

export default {
  id: "packagist",
  name: "Packagist",
  site: "https://packagist.org",
  async fromUrl(url, p) {
    const name = url.hostname === "packagist.org" ? /^\/packages\/([\w.-]+\/[\w.-]+?)(?:\.json)?\/?$/.exec(url.pathname)?.[1] : undefined;
    if (!name) return;
    try {
      return await read(name);
    } catch {
      const meta: Meta = { description: p.description };
      return { externalId: name, url: page(name), title: name, text: p.description ?? name, meta };
    }
  },
  css: `
.packagist-post > * + * { margin-top: 8px; }
.plugin-body .packagist-title { font-size: 15px; font-weight: 600; }
.plugin-body[data-view="card"] .packagist-text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; font-size: 14px; }
.plugin-body .packagist-cmd { overflow-x: auto; padding: 6px 12px; border-radius: 8px; background: var(--muted); font-family: var(--font-mono, ui-monospace, monospace); font-size: 13px; white-space: pre; }
.plugin-body .metrics a { color: inherit; }
`,
  render(b) {
    const m = b.meta as Meta;
    return html`<article class="packagist-post">
      <h3 class="packagist-title">${b.title}</h3>
      ${m.description && html`<p class="packagist-text" dir="auto">${m.description}</p>`}
      <pre class="packagist-cmd">composer require ${b.title}</pre>
      <footer class="metrics">
        ${m.downloads != null && html`<span title="downloads"><b>${full.format(m.downloads)}</b></span>`}
        ${m.monthly != null && html`<span title="monthly downloads"><b>${full.format(m.monthly)}</b>/mo</span>`}
        ${m.stars != null && html`<span title="stars"><b>${full.format(m.stars)}</b></span>`}
        ${m.language && html`<span>${m.language}</span>`}
        ${m.repository && html`<a href="${m.repository}">${URL.parse(m.repository)?.pathname.slice(1) ?? m.repository}</a>`}
      </footer>
    </article>`;
  },
} satisfies Plugin;
