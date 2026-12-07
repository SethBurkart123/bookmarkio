import { html, type Item, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

export type Block = { code?: boolean; text: string };
export type Meta = {
  name: string;
  version?: string;
  description?: string;
  license?: string;
  downloads?: number; // last week
  repository?: string;
  homepage?: string;
  keywords: string[];
  readme: Block[]; // its opening, as plain text
};

const LINK = /^\/package\/((?:@[^/]+\/)?[^/]+)(?:\/v\/[^/]+)?\/?$/;
const get = (href: string) => fetchPublic(href, { headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8000) });

/** The README's opening as paragraphs and code blocks: HTML, images and link targets dropped. */
export function intro(md = ""): Block[] {
  const blocks: Block[] = [];
  for (const [i, part] of md.split(/^ {0,3}(?:```|~~~).*$/m).entries()) {
    const found = i % 2
      ? [{ code: true, text: part.replace(/^\n+|\s+$/g, "") }]
      : part
          .replace(/<!--[\s\S]*?-->|<[^>]+>|!\[[^\]]*\](?:\([^)]*\)|\[[^\]]*\])/g, "")
          .replace(/\[([^\]]*)\](?:\([^)]*\)|\[[^\]]*\])/g, "$1")
          .replace(/^ *\[[^\]]+\]: .*$|^#{1,6} +|\*\*|__|`/gm, "")
          .replace(/\\([\\`*_{}[\]()#+\-.!&<>|])/g, "$1")
          .split(/\n\s*\n/)
          .map((p) => ({ text: p.replace(/[ \t]+$/gm, "").trim() }));
    blocks.push(...found.filter((b) => b.text));
    if (blocks.length >= 10 || blocks.reduce((n, b) => n + b.text.length, 0) > 2400) break;
  }
  return blocks.slice(0, 10);
}

const repo = (r?: string | { url?: string }) => {
  const u = (typeof r === "string" ? r : r?.url)
    ?.replace(/^git\+|\.git$/g, "")
    .replace(/^git:\/\//, "https://")
    .replace(/^git@([^:]+):/, "https://$1/")
    .replace(/^(?:github:)?([\w.-]+\/[\w.-]+)$/, "https://github.com/$1");
  return u && /^https?:\/\//.test(u) ? u : undefined;
};
const web = (u?: string) => (u && /^https?:\/\//.test(u) ? u : undefined);

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat();
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

const ICONS = {
  downloads: ["M12 15V3", "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "m7 10 5 5 5-5"],
  license: ["m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z", "m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z", "M7 21h10", "M12 3v18", "M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2"],
  repository: ["M6 3v12", "M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M18 9a9 9 0 0 1-9 9"],
  homepage: ["M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71", "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"],
};
const icon = (name: keyof typeof ICONS) => html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;

/** npm packages from their npmjs.com page, read from the public registry and download counts. */
export default {
  id: "npm",
  name: "npm",
  site: "https://www.npmjs.com",
  async fromUrl(url, page) {
    const path = /^(www\.)?npmjs\.com$/.test(url.hostname) && url.pathname.match(LINK)?.[1];
    if (!path) return undefined;
    const name = decodeURIComponent(path);
    const item = (meta: Meta, rest: Partial<Item> = {}): Item => ({
      externalId: name,
      url: `https://www.npmjs.com/package/${name}`,
      title: name,
      text: [name, meta.description, meta.keywords.join(" "), ...meta.readme.map((b) => b.text)].filter(Boolean).join("\n"),
      meta,
      ...rest,
    });
    try {
      const [res, week] = await Promise.all([
        get(`https://registry.npmjs.org/${name.replace("/", "%2f")}`),
        get(`https://api.npmjs.org/downloads/point/last-week/${name}`).then((r) => r.json()).catch(() => undefined),
      ]);
      const p = await res.json();
      const version: string = p["dist-tags"].latest;
      const v = p.versions[version];
      const meta: Meta = {
        name,
        version,
        description: v.description,
        license: typeof v.license === "string" ? v.license : v.license?.type,
        downloads: week?.downloads,
        repository: repo(v.repository),
        homepage: web(v.homepage),
        keywords: Array.isArray(v.keywords) ? v.keywords.filter((k: unknown) => typeof k === "string") : [],
        readme: intro(p.readme || v.readme),
      };
      const author = typeof v.author === "string" ? v.author.replace(/\s*[<(].*$/, "") : v.author?.name;
      return item(meta, { author: author || v.maintainers?.[0]?.name, createdAt: p.time?.[version] });
    } catch {
      return item({ name, description: page.description, keywords: [], readme: [] });
    }
  },
  css: `
.npm-pkg > * + * { margin-top: 8px; }
.plugin-body[data-view="detail"] .npm-pkg > * + * { margin-top: 12px; }
.npm-head { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.plugin-body .npm-head h3 { overflow: hidden; font-size: 15px; font-weight: 600; white-space: nowrap; text-overflow: ellipsis; }
.plugin-body[data-view="detail"] .npm-head h3 { font-size: 20px; }
.npm-head span { flex: none; color: var(--muted-foreground); font-family: var(--font-mono); font-size: 13px; }
.npm-head time { flex: none; margin-inline-start: auto; color: var(--muted-foreground); font-size: 13px; }
.plugin-body[data-view="card"] .npm-pkg .text { -webkit-line-clamp: 3; }
.plugin-body .npm-pkg pre { max-height: 480px; overflow: auto; white-space: pre; }
.plugin-body .npm-install { width: fit-content; max-width: 100%; padding: 4px 10px; }
.plugin-body .npm-tags { display: flex; flex-wrap: wrap; gap: 4px; padding: 0; list-style: none; }
.plugin-body[data-view="card"] .npm-tags { flex-wrap: nowrap; overflow: hidden; }
.npm-tags li { flex: none; padding: 0 8px; border-radius: 6px; background: var(--muted); color: var(--muted-foreground); font-size: 12px; line-height: 20px; }
.plugin-body .npm-pkg .metrics a { display: inline-flex; align-items: center; gap: 4px; color: inherit; }
.npm-readme { padding-top: 12px; border-top: 1px solid var(--border); }
.npm-readme > * + * { margin-top: 10px; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const home = m.homepage && !m.homepage.startsWith(m.repository ?? " ") && m.homepage;
    return html`<article class="npm-pkg">
      <header class="npm-head"><h3>${m.name}</h3>${m.version && html`<span>${m.version}</span>`}${b.createdAt && html`<time datetime="${b.createdAt}">${day.format(new Date(b.createdAt))}</time>`}</header>
      ${m.description && html`<p class="text" dir="auto">${m.description}</p>`}
      <pre class="npm-install"><code>npm i ${m.name}</code></pre>
      ${m.keywords.length > 0 && html`<ul class="npm-tags">${m.keywords.map((k) => html`<li>${k}</li>`)}</ul>`}
      <footer class="metrics">
        ${m.downloads != null && html`<span title="${full.format(m.downloads)} weekly downloads">${icon("downloads")}<b>${compact.format(m.downloads)}</b></span>`}
        ${m.license && html`<span>${icon("license")}${m.license}</span>`}
        ${m.repository && html`<a href="${m.repository}">${icon("repository")}${m.repository.replace(/^https?:\/\/(www\.)?(github\.com\/)?/, "")}</a>`}
        ${home && html`<a href="${home}">${icon("homepage")}${new URL(home).hostname}</a>`}
      </footer>
      ${view === "detail" && m.readme.length > 0 && html`<div class="npm-readme">${m.readme.map((r) => (r.code ? html`<pre><code>${r.text}</code></pre>` : html`<p class="text" dir="auto">${r.text}</p>`))}</div>`}
    </article>`;
  },
} satisfies Plugin;
