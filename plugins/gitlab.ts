import { html, type Item, type LinkMeta, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";
import { articleContent, renderArticle } from "./shared/article";

const origin = "https://gitlab.com";

export type Meta = {
  kind: "project" | "issue" | "merge_request";
  project: string; // group/sub/project
  description?: string;
  content?: string;
  stars?: number;
  forks?: number;
  topics?: string[];
  activity?: string;
  state?: string; // opened, closed, merged, locked
  labels?: string[];
  comments?: number;
};

/** gitlab.com/<group…>/<project>[/-/(issues|merge_requests)/<n>] */
function parse(url: URL) {
  if (url.hostname !== "gitlab.com" && url.hostname !== "www.gitlab.com") return;
  const [path = "", rest = ""] = url.pathname.replace(/\/+$/, "").slice(1).split("/-/");
  const segments = path.split("/").filter(Boolean);
  if (segments.length < 2) return;
  const sub = rest.match(/^(issues|merge_requests)\/(\d+)$/);
  if (rest && !sub) return;
  return { project: segments.join("/"), kind: (sub?.[1] === "issues" ? "issue" : sub ? "merge_request" : "project") as Meta["kind"], n: sub?.[2] };
}

async function get(path: string) {
  const res = await fetchPublic(`${origin}/api/v4/${path}`, { headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`GitLab returned HTTP ${res.status}`);
  return res.json();
}

async function read(p: NonNullable<ReturnType<typeof parse>>): Promise<Item> {
  const base = `projects/${encodeURIComponent(p.project)}`;
  if (!p.n) {
    const r = await get(base);
    const readme = URL.parse(r.readme_url ?? "");
    const raw = readme?.origin === origin && readme.href.replace("/-/blob/", "/-/raw/");
    const source = raw ? await fetchPublic(raw, { signal: AbortSignal.timeout(4000) }).then(res => res.ok ? res.text() : "").catch(() => "") : "";
    const rich = source && raw ? articleContent(source, readme!.href, { imageBase: raw }) : {};
    const meta: Meta = { content: rich.content, kind: "project", project: r.path_with_namespace, description: r.description ?? undefined, stars: r.star_count, forks: r.forks_count, topics: r.topics ?? r.tag_list ?? [], activity: r.last_activity_at };
    return { externalId: `project:${r.id}`, url: r.web_url, title: r.name, author: r.namespace?.full_path, createdAt: r.created_at, text: [meta.description, source].filter(Boolean).join("\n\n"), attachments: rich.attachments ?? [], meta };
  }
  const r = await get(`${base}/${p.kind === "issue" ? "issues" : "merge_requests"}/${p.n}`);
  const rich = articleContent(r.description ?? "", r.web_url);
  const meta: Meta = { content: rich.content, kind: p.kind, project: p.project, description: r.description ?? undefined, state: r.state, labels: r.labels ?? [], comments: r.user_notes_count, activity: r.updated_at };
  return { externalId: `${p.kind}:${r.id}`, url: r.web_url, title: r.title, author: r.author?.username, createdAt: r.created_at, text: [r.title, meta.description].filter(Boolean).join("\n\n"), attachments: rich.attachments ?? [], meta };
}

const fallback = (p: NonNullable<ReturnType<typeof parse>>, page: LinkMeta): Item => ({
  externalId: `${p.kind}:${p.project}${p.n ? `#${p.n}` : ""}`, url: `${origin}/${p.project}${p.n ? `/-/${p.kind === "issue" ? "issues" : "merge_requests"}/${p.n}` : ""}`,
  title: page.title, text: page.description ?? "", attachments: [], meta: { kind: p.kind, project: p.project, description: page.description } satisfies Meta,
});

const ICONS = {
  star: "M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z",
  fork: "M6 3v6a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V3M12 12v9",
  comments: "M7.9 20A9 9 0 1 0 4 16.1L2 22Z",
};
const icon = (name: keyof typeof ICONS) => html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name]}" /></svg>`;
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const count = (name: keyof typeof ICONS, n: number | undefined, label: string) =>
  n != null && html`<span title="${n} ${label}">${icon(name)}<b>${compact.format(n)}</b></span>`;

export default {
  id: "gitlab",
  name: "GitLab",
  site: origin,
  async fromUrl(url, page) {
    const p = parse(url);
    if (!p) return;
    try {
      return await read(p);
    } catch {
      return fallback(p, page);
    }
  },
  css: `
.gitlab-post > * + * { margin-top: 8px; }
.plugin-body .gitlab-project { color: var(--muted-foreground); font-size: 13px; }
.plugin-body .gitlab-title { display: flex; gap: 8px; align-items: baseline; font-size: 15px; font-weight: 600; line-height: 1.35; }
.plugin-body[data-view="detail"] .gitlab-title { font-size: 20px; }
.gitlab-state { flex: none; width: 10px; height: 10px; border-radius: 50%; background: var(--muted-foreground); }
.gitlab-state[data-state="opened"] { background: #1f9d55; }
.gitlab-state[data-state="merged"] { background: #7c5cd6; }
.gitlab-state[data-state="closed"] { background: #d1453b; }
.gitlab-text { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 14px; }
.plugin-body[data-view="card"] .gitlab-text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.gitlab-chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 0; list-style: none; }
.gitlab-chips li { padding: 1px 8px; border: 1px solid var(--border); border-radius: 999px; background: var(--muted); font-size: 12px; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const chips = m.kind === "project" ? m.topics : m.labels;
    return html`<article class="gitlab-post">
      ${m.kind !== "project" && html`<p class="gitlab-project">${m.project}</p>`}
      <h3 class="gitlab-title" dir="auto">${m.state && html`<span class="gitlab-state" data-state="${m.state}" role="img" aria-label="${m.state}"></span>`}<span>${b.title ?? m.project}</span></h3>
      ${m.description && (m.kind === "project" || view === "card" || !m.content) && html`<p class="gitlab-text" dir="auto">${m.description}</p>`}
      ${view === "detail" && m.content && renderArticle(m.content, b.attachments)}
      ${!!chips?.length && html`<ul class="gitlab-chips">${chips.map((c) => html`<li>${c}</li>`)}</ul>`}
      <footer class="metrics">
        ${count("star", m.stars, "stars")}
        ${count("fork", m.forks, "forks")}
        ${count("comments", m.comments, "comments")}
        ${b.author && html`<span>${b.author}</span>`}
        ${(m.activity ?? b.createdAt) && html`<span><time datetime="${m.activity ?? b.createdAt}">${day.format(new Date((m.activity ?? b.createdAt)!))}</time></span>`}
      </footer>
    </article>`;
  },
} satisfies Plugin;
