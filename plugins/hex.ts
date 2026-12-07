import { html, type Item, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

export type Meta = {
  version?: string;
  description?: string;
  downloads?: number;
  recent?: number;
  license?: string;
  updatedAt?: string;
  repository?: string;
};

type Api = {
  name: string; latest_stable_version: string | null; latest_version: string | null; updated_at: string; inserted_at: string;
  meta: { description: string | null; licenses: string[] | null; links: Record<string, string> | null };
  downloads: { all?: number; recent?: number };
};

const page = (name: string) => `https://hex.pm/packages/${name}`;
const full = new Intl.NumberFormat();
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

async function read(name: string): Promise<Item> {
  const res = await fetchPublic(`https://hex.pm/api/packages/${encodeURIComponent(name)}`, { headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`hex.pm returned HTTP ${res.status}`);
  const p = (await res.json()) as Api;
  const links = Object.values(p.meta.links ?? {});
  const meta: Meta = {
    version: p.latest_stable_version ?? p.latest_version ?? undefined, description: p.meta.description?.trim() || undefined,
    downloads: p.downloads.all, recent: p.downloads.recent, license: p.meta.licenses?.join(", ") || undefined, updatedAt: p.updated_at,
    repository: links.find((l) => /github\.com|gitlab\.com/.test(l)) ?? links[0],
  };
  return { externalId: p.name, url: page(p.name), title: p.name, createdAt: p.inserted_at, text: [p.name, meta.description].filter(Boolean).join("\n"), attachments: [], meta };
}

export default {
  id: "hex",
  name: "Hex",
  site: "https://hex.pm",
  async fromUrl(url, p) {
    const name = url.hostname === "hex.pm" ? /^\/packages\/(\w+)(?:\/[^/]+)?\/?$/.exec(url.pathname)?.[1] : undefined;
    if (!name) return;
    try {
      return await read(name);
    } catch {
      const meta: Meta = { description: p.description };
      return { externalId: name, url: page(name), title: name, text: p.description ?? name, meta };
    }
  },
  css: `
.hex-post > * + * { margin-top: 8px; }
.plugin-body .hex-title { font-size: 15px; font-weight: 600; }
.plugin-body .hex-title small { margin-inline-start: 6px; color: var(--muted-foreground); font-weight: 400; font-variant-numeric: tabular-nums; }
.plugin-body[data-view="card"] .hex-text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; font-size: 14px; }
.plugin-body .hex-cmd { overflow-x: auto; padding: 6px 12px; border-radius: 8px; background: var(--muted); font-family: var(--font-mono, ui-monospace, monospace); font-size: 13px; white-space: pre; }
.plugin-body .metrics a { color: inherit; }
`,
  render(b) {
    const m = b.meta as Meta;
    return html`<article class="hex-post">
      <h3 class="hex-title">${b.title}${m.version && html`<small>${m.version}</small>`}</h3>
      ${m.description && html`<p class="hex-text" dir="auto">${m.description}</p>`}
      ${m.version && html`<pre class="hex-cmd">{:${b.title}, "~> ${m.version}"}</pre>`}
      <footer class="metrics">
        ${m.downloads != null && html`<span title="downloads"><b>${full.format(m.downloads)}</b></span>`}
        ${m.recent != null && html`<span title="recent downloads">${full.format(m.recent)}</span>`}
        ${m.license && html`<span>${m.license}</span>`}
        ${m.updatedAt && html`<span><time datetime="${m.updatedAt}">${day.format(new Date(m.updatedAt))}</time></span>`}
        ${m.repository && html`<a href="${m.repository}">${URL.parse(m.repository)?.pathname.slice(1) || m.repository}</a>`}
      </footer>
    </article>`;
  },
} satisfies Plugin;
