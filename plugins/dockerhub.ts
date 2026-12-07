import { html, type Item, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

export type Meta = {
  description?: string;
  stars?: number;
  pulls?: number;
  updatedAt?: string;
};

type Api = { name: string; namespace: string; description: string | null; star_count: number; pull_count: number; last_updated: string | null };

const official = (ns: string) => ns === "library";
const page = (ns: string, name: string) => (official(ns) ? `https://hub.docker.com/_/${name}` : `https://hub.docker.com/r/${ns}/${name}`);
const image = (id: string) => (id.startsWith("library/") ? id.slice(8) : id);
const full = new Intl.NumberFormat();
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

async function read(ns: string, name: string): Promise<Item> {
  const res = await fetchPublic(`https://hub.docker.com/v2/repositories/${ns}/${name}/`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Docker Hub returned HTTP ${res.status}`);
  const r = (await res.json()) as Api;
  const meta: Meta = { description: r.description?.trim() || undefined, stars: r.star_count, pulls: r.pull_count, updatedAt: r.last_updated ?? undefined };
  const id = `${r.namespace}/${r.name}`;
  return { externalId: id, url: page(r.namespace, r.name), title: image(id), text: [image(id), meta.description].filter(Boolean).join("\n"), attachments: [], meta };
}

export default {
  id: "dockerhub",
  name: "Docker Hub",
  site: "https://hub.docker.com",
  async fromUrl(url, p) {
    const m = url.hostname === "hub.docker.com" ? /^\/(?:_|r\/([\w.-]+))\/([\w.-]+)(?:\/.*)?$/.exec(url.pathname) : null;
    if (!m) return;
    const ns = m[1] ?? "library", name = m[2]!;
    try {
      return await read(ns, name);
    } catch {
      const id = `${ns}/${name}`;
      return { externalId: id, url: page(ns, name), title: image(id), text: p.description ?? image(id), meta: { description: p.description } satisfies Meta };
    }
  },
  css: `
.dockerhub-post > * + * { margin-top: 8px; }
.plugin-body .dockerhub-title { font-size: 15px; font-weight: 600; }
.plugin-body[data-view="card"] .dockerhub-text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; font-size: 14px; }
.plugin-body .dockerhub-cmd { overflow-x: auto; padding: 6px 12px; border-radius: 8px; background: var(--muted); font-family: var(--font-mono, ui-monospace, monospace); font-size: 13px; white-space: pre; }
`,
  render(b) {
    const m = b.meta as Meta;
    return html`<article class="dockerhub-post">
      <h3 class="dockerhub-title">${b.title}</h3>
      ${m.description && html`<p class="dockerhub-text" dir="auto">${m.description}</p>`}
      <pre class="dockerhub-cmd">docker pull ${b.title}</pre>
      <footer class="metrics">
        ${m.pulls != null && html`<span title="pulls"><b>${full.format(m.pulls)}</b></span>`}
        ${m.stars != null && html`<span title="stars"><b>${full.format(m.stars)}</b></span>`}
        ${m.updatedAt && html`<span><time datetime="${m.updatedAt}">${day.format(new Date(m.updatedAt))}</time></span>`}
      </footer>
    </article>`;
  },
} satisfies Plugin;
