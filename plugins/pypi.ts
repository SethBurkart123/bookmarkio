import { html, type Item, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";
import { articleContent, articleText, renderArticle } from "./shared/article";

export type Meta = {
  name: string;
  version?: string;
  description?: string;
  license?: string;
  repository?: string;
  homepage?: string;
  keywords: string[]; // keywords, else the classifier topics
  content?: string;
  readme?: { code?: boolean; text: string }[];
};

const LINK = /^\/project\/([^/]+)(?:\/[^/]+)?\/?$/;

const web = (u?: string) => (u && /^https?:\/\//.test(u) ? u : undefined);
const last = (classifiers: string[], kind: string) => classifiers.filter((c) => c.startsWith(`${kind} ::`)).map((c) => c.split(" :: ").at(-1)!);

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

const ICONS = {
  license: ["m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z", "m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z", "M7 21h10", "M12 3v18", "M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2"],
  repository: ["M6 3v12", "M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M18 9a9 9 0 0 1-9 9"],
  homepage: ["M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71", "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"],
};
const icon = (name: keyof typeof ICONS) => html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;

/** Python packages from their pypi.org page, read from PyPI's JSON API. */
export default {
  id: "pypi",
  name: "PyPI",
  site: "https://pypi.org",
  async fromUrl(url, page) {
    const path = /^(www\.)?pypi\.org$/.test(url.hostname) && url.pathname.match(LINK)?.[1];
    if (!path) return undefined;
    const id = decodeURIComponent(path).toLowerCase().replace(/[-_.]+/g, "-"); // PEP 503 name
    const item = (meta: Meta, rest: Partial<Item> = {}, fallbackText = ""): Item => ({
      externalId: id,
      url: `https://pypi.org/project/${id}/`,
      title: meta.name,
      text: [meta.name, meta.description, meta.keywords.join(" "), articleText(meta.content) || fallbackText].filter(Boolean).join("\n"),
      meta,
      ...rest,
    });
    try {
      const deadline = AbortSignal.timeout(8000);
      const res = await fetchPublic(`https://pypi.org/pypi/${id}/json`, { headers: { "User-Agent": "bookmarkest" }, signal: deadline });
      const { info: i, urls } = await res.json();
      const classifiers: string[] = i.classifiers ?? [];
      const links: Record<string, string> = i.project_urls ?? {};
      const readme: string = typeof i.description === "string" && i.description !== "UNKNOWN" ? i.description : "";
      const base = `https://pypi.org/project/${id}/`;
      const type = i.description_content_type?.split(";")[0]?.trim();
      const rendered = type === "text/x-rst" && readme
        ? await fetchPublic(base, { signal: deadline }).then(res => res.ok ? res.text() : "").catch(() => "")
        : "";
      const rich = articleContent(rendered, base, { html: true, selector: ".project-description" });
      const plain = type === "text/plain" || type === "text/x-rst";
      const content = rich.content ? rich : plain
        ? articleContent(String(html`<div>${readme.split(/\n\s*\n/).map(p => html`<p>${p}</p>`)}</div>`), base, { html: true })
        : articleContent(readme, base);
      const meta: Meta = {
        content: content.content,
        name: i.name,
        version: i.version,
        description: i.summary || undefined,
        license: i.license_expression || (i.license?.length <= 40 && i.license) || last(classifiers, "License").at(-1),
        repository: web(Object.entries(links).find(([k]) => /source|repo|code|github/i.test(k))?.[1]),
        homepage: web(links.Homepage ?? links.homepage ?? i.home_page),
        keywords: [...new Set(i.keywords ? i.keywords.split(i.keywords.includes(",") ? "," : " ").map((k: string) => k.trim()).filter(Boolean) : last(classifiers, "Topic"))] as string[],
      };
      const author = (i.author || i.author_email || "").split(",")[0].replace(/\s*<.*$/, "");
      return item(meta, { attachments: content.attachments, author: author.includes("@") ? undefined : author || undefined, createdAt: urls?.[0]?.upload_time_iso_8601 }, readme);
    } catch {
      return item({ name: decodeURIComponent(path), description: page.description, keywords: [] });
    }
  },
  css: `
.pypi-pkg > * + * { margin-top: 8px; }
.plugin-body[data-view="detail"] .pypi-pkg > * + * { margin-top: 12px; }
.pypi-head { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.plugin-body .pypi-head h3 { overflow: hidden; font-size: 15px; font-weight: 600; white-space: nowrap; text-overflow: ellipsis; }
.plugin-body[data-view="detail"] .pypi-head h3 { font-size: 20px; }
.pypi-head span { flex: none; color: var(--muted-foreground); font-family: var(--font-mono); font-size: 13px; }
.pypi-head time { flex: none; margin-inline-start: auto; color: var(--muted-foreground); font-size: 13px; }
.plugin-body[data-view="card"] .pypi-pkg .text { -webkit-line-clamp: 3; }
.plugin-body .pypi-pkg pre { max-height: 480px; overflow: auto; white-space: pre; }
.plugin-body .pypi-install { width: fit-content; max-width: 100%; padding: 4px 10px; }
.plugin-body .pypi-tags { display: flex; flex-wrap: wrap; gap: 4px; padding: 0; list-style: none; }
.plugin-body[data-view="card"] .pypi-tags { flex-wrap: nowrap; overflow: hidden; }
.pypi-tags li { flex: none; padding: 0 8px; border-radius: 6px; background: var(--muted); color: var(--muted-foreground); font-size: 12px; line-height: 20px; }
.plugin-body .pypi-pkg .metrics a { display: inline-flex; align-items: center; gap: 4px; color: inherit; }
.pypi-readme { padding-top: 12px; border-top: 1px solid var(--border); }
.pypi-readme > * + * { margin-top: 10px; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const home = m.homepage && !m.homepage.startsWith(m.repository ?? " ") && m.homepage;
    return html`<article class="pypi-pkg">
      <header class="pypi-head"><h3>${m.name}</h3>${m.version && html`<span>${m.version}</span>`}${b.createdAt && html`<time datetime="${b.createdAt}">${day.format(new Date(b.createdAt))}</time>`}</header>
      ${m.description && html`<p class="text" dir="auto">${m.description}</p>`}
      <pre class="pypi-install"><code>pip install ${m.name}</code></pre>
      ${m.keywords.length > 0 && html`<ul class="pypi-tags">${m.keywords.map((k) => html`<li>${k}</li>`)}</ul>`}
      <footer class="metrics">
        ${m.license && html`<span>${icon("license")}${m.license}</span>`}
        ${m.repository && html`<a href="${m.repository}">${icon("repository")}${m.repository.replace(/^https?:\/\/(www\.)?(github\.com\/)?/, "")}</a>`}
        ${home && html`<a href="${home}">${icon("homepage")}${new URL(home).hostname}</a>`}
      </footer>
      ${view === "detail" && (m.content ? renderArticle(m.content, b.attachments) : m.readme?.length && html`<div class="pypi-readme">${m.readme.slice(0, 10).map((r) => (r.code ? html`<pre><code>${r.text}</code></pre>` : html`<p class="text" dir="auto">${r.text}</p>`))}</div>`)}
    </article>`;
  },
} satisfies Plugin;
