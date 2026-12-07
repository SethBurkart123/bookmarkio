import { html, type Item, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

export type Meta = {
  kind: "formula" | "cask";
  version?: string;
  description?: string;
  installs?: number; // last 30 days
  license?: string;
  homepage?: string;
};

type Api = {
  desc: string | null;
  homepage: string | null;
  license?: string | null;
  versions?: { stable: string | null };
  version?: string;
  analytics?: { install?: { "30d"?: Record<string, number> } };
};

const page = (kind: Meta["kind"], name: string) => `https://formulae.brew.sh/${kind}/${name}`;
const full = new Intl.NumberFormat();

async function read(kind: Meta["kind"], name: string): Promise<Item> {
  const res = await fetchPublic(`https://formulae.brew.sh/api/${kind}/${encodeURIComponent(name)}.json`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`formulae.brew.sh returned HTTP ${res.status}`);
  const a = (await res.json()) as Api;
  const meta: Meta = {
    kind, version: a.versions?.stable ?? a.version ?? undefined, description: a.desc?.trim() || undefined,
    installs: a.analytics?.install?.["30d"]?.[name], license: a.license ?? undefined, homepage: a.homepage ?? undefined,
  };
  return { externalId: `${kind}:${name}`, url: page(kind, name), title: name, text: [name, meta.description].filter(Boolean).join("\n"), attachments: [], meta };
}

export default {
  id: "homebrew",
  name: "Homebrew",
  site: "https://brew.sh",
  async fromUrl(url, p) {
    const m = url.hostname === "formulae.brew.sh" ? /^\/(formula|cask)\/([\w@.+-]+)\/?$/.exec(url.pathname) : null;
    if (!m) return;
    const kind = m[1] as Meta["kind"];
    const name = m[2]!;
    try {
      return await read(kind, name);
    } catch {
      const meta: Meta = { kind, description: p.description };
      return { externalId: `${kind}:${name}`, url: page(kind, name), title: name, text: p.description ?? name, meta };
    }
  },
  css: `
.homebrew-post > * + * { margin-top: 8px; }
.plugin-body .homebrew-title { font-size: 15px; font-weight: 600; }
.plugin-body .homebrew-title small { margin-inline-start: 6px; color: var(--muted-foreground); font-weight: 400; font-variant-numeric: tabular-nums; }
.plugin-body[data-view="card"] .homebrew-text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; font-size: 14px; }
.plugin-body .homebrew-cmd { overflow-x: auto; padding: 6px 12px; border-radius: 8px; background: var(--muted); font-family: var(--font-mono, ui-monospace, monospace); font-size: 13px; white-space: pre; }
.plugin-body .metrics a { color: inherit; }
`,
  render(b) {
    const m = b.meta as Meta;
    return html`<article class="homebrew-post">
      <h3 class="homebrew-title">${b.title}${m.version && html`<small>${m.version}</small>`}</h3>
      ${m.description && html`<p class="homebrew-text" dir="auto">${m.description}</p>`}
      <pre class="homebrew-cmd">brew install ${m.kind === "cask" ? "--cask " : ""}${b.title}</pre>
      <footer class="metrics">
        ${m.installs != null && html`<span title="installs, last 30 days"><b>${full.format(m.installs)}</b></span>`}
        ${m.license && html`<span>${m.license}</span>`}
        ${m.homepage && html`<a href="${m.homepage}">${URL.parse(m.homepage)?.hostname ?? m.homepage}</a>`}
      </footer>
    </article>`;
  },
} satisfies Plugin;
