import { html, type Item, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

export type Meta = {
  version?: string;
  description?: string;
  score?: number;
  updatedAt?: string;
  runtimes: string[];
  repository?: string;
};

type Api = {
  scope: string; name: string; description: string | null; latestVersion: string | null; score: number | null; updatedAt: string; createdAt?: string;
  githubRepository: { owner: string; name: string } | null; runtimeCompat: Record<string, boolean | undefined> | null;
};

const page = (id: string) => `https://jsr.io/${id}`;
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

async function read(scope: string, name: string): Promise<Item> {
  const res = await fetchPublic(`https://api.jsr.io/scopes/${scope}/packages/${name}`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`jsr.io returned HTTP ${res.status}`);
  const p = (await res.json()) as Api;
  const id = `@${p.scope}/${p.name}`;
  const gh = p.githubRepository;
  const meta: Meta = {
    version: p.latestVersion ?? undefined, description: p.description?.trim() || undefined, score: p.score ?? undefined, updatedAt: p.updatedAt,
    runtimes: Object.entries(p.runtimeCompat ?? {}).filter(([, ok]) => ok).map(([r]) => r), repository: gh ? `https://github.com/${gh.owner}/${gh.name}` : undefined,
  };
  return { externalId: id, url: page(id), title: id, createdAt: p.createdAt ?? p.updatedAt, text: [id, meta.description].filter(Boolean).join("\n"), attachments: [], meta };
}

export default {
  id: "jsr",
  name: "JSR",
  site: "https://jsr.io",
  async fromUrl(url, p) {
    const m = url.hostname === "jsr.io" ? /^\/@([a-z0-9-]+)\/([a-z0-9-]+)(?:@[^/]+)?(?:\/.*)?$/.exec(url.pathname) : undefined;
    if (!m) return;
    const id = `@${m[1]}/${m[2]}`;
    try {
      return await read(m[1]!, m[2]!);
    } catch {
      const meta: Meta = { description: p.description, runtimes: [] };
      return { externalId: id, url: page(id), title: id, text: p.description ?? id, meta };
    }
  },
  css: `
.jsr-post > * + * { margin-top: 8px; }
.plugin-body .jsr-title { font-size: 15px; font-weight: 600; }
.plugin-body .jsr-title small { margin-inline-start: 6px; color: var(--muted-foreground); font-weight: 400; font-variant-numeric: tabular-nums; }
.plugin-body[data-view="card"] .jsr-text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; font-size: 14px; }
.plugin-body .jsr-cmd { overflow-x: auto; padding: 6px 12px; border-radius: 8px; background: var(--muted); font-family: var(--font-mono, ui-monospace, monospace); font-size: 13px; white-space: pre; }
.jsr-tags { display: flex; flex-wrap: wrap; gap: 6px; padding: 0; list-style: none; }
.jsr-tags li { padding: 1px 8px; border: 1px solid var(--border); border-radius: 999px; color: var(--muted-foreground); font-size: 12px; }
.plugin-body .metrics a { color: inherit; }
`,
  render(b) {
    const m = b.meta as Meta;
    return html`<article class="jsr-post">
      <h3 class="jsr-title">${b.title}${m.version && html`<small>${m.version}</small>`}</h3>
      ${m.description && html`<p class="jsr-text" dir="auto">${m.description}</p>`}
      <pre class="jsr-cmd">bunx jsr add ${b.title}</pre>
      ${m.runtimes.length > 0 && html`<ul class="jsr-tags">${m.runtimes.map((r) => html`<li>${r}</li>`)}</ul>`}
      <footer class="metrics">
        ${m.score != null && html`<span title="score"><b>${m.score}%</b></span>`}
        ${m.updatedAt && html`<span><time datetime="${m.updatedAt}">${day.format(new Date(m.updatedAt))}</time></span>`}
        ${m.repository && html`<a href="${m.repository}">${URL.parse(m.repository)?.pathname.slice(1) ?? m.repository}</a>`}
      </footer>
    </article>`;
  },
} satisfies Plugin;
