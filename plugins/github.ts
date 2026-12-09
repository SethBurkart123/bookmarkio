import { html, mediaSrc, type Bookmark, type Item, type LinkMeta, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";
import { articleContent, renderArticle } from "./shared/article";

type Kind = "repo" | "issue" | "pull" | "release" | "gist";
type Label = { name: string; color: string };

export type Meta = {
  kind: Kind;
  repo?: string; // owner/name; a gist's owner
  avatar?: string; // the owner's, or the author's for issues, pulls and releases
  language?: string;
  stars?: number;
  forks?: number;
  issues?: number;
  license?: string;
  topics?: string[];
  pushedAt?: string;
  readme?: string;
  content?: string;
  number?: number;
  state?: "open" | "closed" | "merged" | "draft";
  labels?: Label[];
  comments?: number;
  tag?: string;
  files?: string[];
  code?: string; // the first file's content
};

type Link = { kind: Kind; id: string; url: string; api: string; owner?: string; repo?: string };

const RESERVED = new Set("about apps collections customer-stories enterprise events explore features login marketplace notifications orgs pricing readme security settings site sponsors topics trending users".split(" "));

function link(url: URL): Link | undefined {
  if (url.hostname === "gist.github.com") {
    const [, owner, hex] = /^\/(?:([\w-]+)\/)?([0-9a-f]{20,32})\/?$/i.exec(url.pathname) ?? [];
    const id = hex?.toLowerCase();
    return id ? { kind: "gist", id: "gist:" + id, url: `https://gist.github.com/${id}`, api: `/gists/${id}`, owner } : undefined;
  }
  if (url.hostname !== "github.com" && url.hostname !== "www.github.com") return;
  const [, owner, name, rest = ""] = /^\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(\/.*)?$/.exec(url.pathname) ?? [];
  if (!owner || !name || RESERVED.has(owner.toLowerCase())) return;
  const repo = `${owner}/${name}`, key = repo.toLowerCase(), base = { owner, repo };
  if (/^\/?$/.test(rest)) return { ...base, kind: "repo", id: key, url: `https://github.com/${repo}`, api: `/repos/${repo}` };
  const [, section, n] = /^\/(issues|pull)\/(\d+)(\/[\w-]*)?\/?$/.exec(rest) ?? [];
  if (n) return { ...base, kind: section === "pull" ? "pull" : "issue", id: `${key}#${n}`, url: `https://github.com/${repo}/${section}/${n}`, api: `/repos/${repo}/issues/${n}` };
  const tag = /^\/releases\/tag\/(.+?)\/?$/.exec(rest)?.[1];
  if (tag) return { ...base, kind: "release", id: `${key}@${decodeURIComponent(tag)}`, url: `https://github.com/${repo}/releases/tag/${tag}`, api: `/repos/${repo}/releases/tags/${tag}` };
}

// Unauthenticated: 60 requests an hour, so any failure (403/429 included) leaves the page's own preview.
const get = (path: string, raw = false): Promise<any> =>
  fetchPublic("https://api.github.com" + path, {
    headers: { "User-Agent": "bookmarkest", Accept: raw ? "application/vnd.github.raw" : "application/vnd.github+json" },
    signal: AbortSignal.timeout(8000),
  }).then((r) => (r.ok ? (raw ? r.text() : r.json()) : undefined)).catch(() => undefined);

const lines = (text: string | undefined, n: number) => text?.split("\n").slice(0, n).join("\n");

function item(l: Link, d: any, readme?: string): Item {
  const at = { externalId: l.id, url: l.url };
  if (l.kind === "repo") {
    const branch = encodeURIComponent(d.default_branch ?? "main");
    const rich = articleContent(readme ?? "", `${l.url}/blob/${branch}/`, { imageBase: `https://raw.githubusercontent.com/${l.repo}/${branch}/` });
    return { ...at, title: d.name, text: d.description ?? "", author: d.owner?.login, createdAt: d.created_at, attachments: rich.attachments, meta: {
      kind: "repo", repo: d.full_name, avatar: d.owner?.avatar_url, language: d.language ?? undefined, stars: d.stargazers_count, forks: d.forks_count,
      issues: d.open_issues_count, license: d.license?.spdx_id !== "NOASSERTION" ? d.license?.spdx_id : undefined, topics: d.topics, pushedAt: d.pushed_at,
      readme: readme?.trim(), content: rich.content,
    } satisfies Meta };
  }
  if (l.kind === "release") {
    const rich = articleContent(d.body ?? "", l.url);
    return { ...at, title: d.name || d.tag_name, text: d.body ?? "", author: d.author?.login, createdAt: d.published_at ?? d.created_at, attachments: rich.attachments,
      meta: { kind: "release", repo: l.repo, avatar: d.author?.avatar_url, tag: d.tag_name, content: rich.content } satisfies Meta };
  }
  if (l.kind === "gist") {
    const files = Object.values(d.files ?? {}) as { filename: string; content?: string }[];
    const code = files[0]?.content;
    return { ...at, title: d.description || files[0]?.filename, text: files.map((f) => f.content).filter(Boolean).join("\n\n"), author: d.owner?.login, createdAt: d.created_at,
      meta: { kind: "gist", repo: d.owner?.login, avatar: d.owner?.avatar_url, files: files.map((f) => f.filename), code } satisfies Meta };
  }
  const pull = d.pull_request;
  const rich = articleContent(d.body ?? "", at.url);
  return { ...at, url: `https://github.com/${l.repo}/${pull ? "pull" : "issues"}/${d.number}`, title: d.title, text: d.body ?? "", author: d.user?.login, createdAt: d.created_at, attachments: rich.attachments, meta: {
    content: rich.content, kind: pull ? "pull" : "issue", repo: l.repo, avatar: d.user?.avatar_url, number: d.number, comments: d.comments,
    state: pull?.merged_at ? "merged" : d.state === "closed" ? "closed" : d.draft ? "draft" : "open",
    labels: (d.labels ?? []).map((x: Label) => ({ name: x.name, color: x.color })),
  } satisfies Meta };
}

async function fromUrl(url: URL, page: LinkMeta): Promise<Item | undefined> {
  const l = link(url);
  if (!l) return;
  const [d, readme] = await Promise.all([get(l.api), l.kind === "repo" ? get(l.api + "/readme", true) : undefined]);
  if (d) return item(l, d, readme);
  return { externalId: l.id, url: l.url, title: page.title, text: page.description ?? "", author: page.author ?? l.owner, createdAt: page.publishedAt,
    attachments: page.image ? [{ type: "image", url: page.image }] : [], meta: { kind: l.kind, repo: l.repo } satisfies Meta };
}

const c = (x: number, y: number, r = 3) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
const ICONS = {
  open: [c(12, 12, 10), c(12, 12, 1)],
  done: [c(12, 12, 10), "m9 12 2 2 4-4"],
  pull: [c(18, 18), c(6, 6), "M13 6h3a2 2 0 0 1 2 2v7", "M6 9v12"],
  merged: [c(18, 18), c(6, 6), "M6 21V9a9 9 0 0 0 9 9"],
  draft: [c(18, 18), c(6, 6), "M18 6V5", "M18 11v1", "M6 9v12"],
  shut: [c(18, 18), c(6, 6), "M6 9v12", "m21 3-6 6", "m21 9-6-6", "M18 11.5V15"],
  star: ["M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"],
  fork: [c(12, 18), c(6, 6), c(18, 6), "M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9", "M12 12v3"],
  comment: ["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"],
  license: ["m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z", "m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z", "M7 21h10", "M12 3v18", "M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2"],
  push: [c(12, 12), "M3 12h6", "M15 12h6"],
  tag: ["M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z", c(7.5, 7.5, 0.5)],
  file: ["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z", "M14 2v4a2 2 0 0 0 2 2h4", "m10 13-2 2 2 2", "m14 17 2-2-2-2"],
};
const icon = (name: keyof typeof ICONS, label?: string) =>
  html`<svg class="icon" viewBox="0 0 24 24" ${label ? html`role="img" aria-label="${label}"` : html`aria-hidden="true"`}>${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;

// The page's own colours; a style attribute would be blocked by the app's CSP, an SVG fill is not.
const LANGUAGES: Record<string, string> = {
  TypeScript: "3178c6", JavaScript: "f1e05a", Python: "3572a5", Rust: "dea584", Go: "00add8", Java: "b07219", Kotlin: "a97bff", Swift: "f05138",
  C: "555555", "C++": "f34b7d", "C#": "178600", Ruby: "701516", PHP: "4f5d95", Shell: "89e051", HTML: "e34c26", CSS: "663399", Zig: "ec915c",
  Dart: "00b4ab", Vue: "41b883", Lua: "000080", "Jupyter Notebook": "da5b0b", Nix: "7e7eff", Elixir: "6e4a7e", Haskell: "5e5086",
};
const dot = (hex?: string) =>
  /^[0-9a-f]{6}$/i.test(hex ?? "") && html`<svg class="github-dot" viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="4.5" fill="#${hex}" /></svg>`;

const STATES = { issue: { open: "open", closed: "done" }, pull: { open: "pull", draft: "draft", merged: "merged", closed: "shut" } } as const;
const count = new Intl.NumberFormat(undefined, { notation: "compact" });
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const num = (name: keyof typeof ICONS, label: string, n?: number) => n !== undefined && html`<span title="${label}">${icon(name, label)}<b>${count.format(n)}</b></span>`;
const date = (iso: string | undefined, name?: keyof typeof ICONS, label?: string) =>
  iso && html`<span>${name && icon(name, label)}<time datetime="${iso}">${day.format(new Date(iso))}</time></span>`;

function head(b: Bookmark, m: Meta) {
  const state = m.kind === "issue" || m.kind === "pull" ? (STATES[m.kind] as Record<string, keyof typeof ICONS>)[m.state ?? "open"] : undefined;
  const lead = state ? html`<span class="github-state github-${m.state ?? "open"}${m.kind === "pull" ? " github-pr" : ""}">${icon(state, m.state ?? "open")}</span>`
    : m.kind === "release" ? icon("tag")
    : m.avatar && html`<img class="avatar" src="${m.avatar}" alt="" width="20" height="20" loading="lazy" />`;
  const where = m.kind === "repo" || m.kind === "gist" ? b.author : m.repo;
  return html`<p class="github-head">${lead}<span>${where}</span>${m.number && html`<span class="meta">#${m.number}</span>`}</p>`;
}

function chips(m: Meta) {
  const list = m.labels?.map((l) => html`<span class="github-chip">${dot(l.color)}${l.name}</span>`)
    ?? m.topics?.map((t) => html`<span class="github-chip">${t}</span>`)
    ?? m.files?.map((f) => html`<span class="github-chip github-file">${f}</span>`)
    ?? (m.tag ? [html`<span class="github-chip github-file">${m.tag}</span>`] : []);
  return list.length > 0 && html`<p class="github-chips">${list}</p>`;
}

function metrics(b: Bookmark, m: Meta) {
  const author = m.kind !== "repo" && m.kind !== "gist" && b.author && html`<span>${m.avatar && html`<img class="avatar" src="${m.avatar}" alt="" width="16" height="16" loading="lazy" />`}${b.author}</span>`;
  const items = [
    author,
    m.language && html`<span>${dot(LANGUAGES[m.language] ?? "8b8b8b")}${m.language}</span>`,
    num("star", "Stars", m.stars), num("fork", "Forks", m.forks), num("open", "Open issues", m.issues),
    m.license && html`<span>${icon("license", "License")}${m.license}</span>`,
    num("comment", "Comments", m.comments),
    m.kind === "repo" ? date(m.pushedAt, "push", "Last push") : date(b.createdAt),
  ].filter(Boolean);
  return items.length > 0 && html`<footer class="metrics">${items}</footer>`;
}

export default {
  id: "github",
  name: "GitHub",
  site: "https://github.com",
  fromUrl,
  css: `
.github > * + * { margin-top: 8px; }
.github-head { display: flex; align-items: center; gap: 8px; min-width: 0; color: var(--muted-foreground); font-size: 13px; white-space: nowrap; }
.github-head > span { overflow: hidden; text-overflow: ellipsis; }
.github-head > .meta { flex: none; font-size: 13px; font-variant-numeric: tabular-nums; }
.plugin-body .github-head .avatar { width: 20px; height: 20px; border-radius: 6px; }
.github-state { display: grid; flex: none; }
.github-open { color: var(--tag-green); }
.github-merged, .github-closed { color: var(--tag-purple); }
.github-pr.github-closed { color: var(--tag-red); }
.github-draft { color: var(--muted-foreground); }
.plugin-body .github-title { font-size: 15px; font-weight: 600; line-height: 1.35; }
.plugin-body[data-view="detail"] .github-title { font-size: 20px; line-height: 1.3; }
.plugin-body[data-view="card"] .github-title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.plugin-body[data-view="card"] .github .text { -webkit-line-clamp: 3; font-size: 14px; }
.github-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.plugin-body[data-view="card"] .github-chips { flex-wrap: nowrap; overflow: hidden; mask-image: linear-gradient(to left, transparent, #000 32px); }
.github-chip { display: inline-flex; flex: none; align-items: center; gap: 6px; padding: 0 8px; border: 1px solid var(--border); border-radius: 9999px; background: var(--muted); color: var(--muted-foreground); font-size: 12px; font-weight: 500; line-height: 20px; white-space: nowrap; }
.github-file { border-radius: 6px; font-family: var(--font-mono); font-weight: 400; }
.github-dot { flex: none; width: 10px; height: 10px; stroke: var(--border); }
.plugin-body .metrics .avatar { width: 16px; height: 16px; }
.plugin-body pre.github-code { overflow: auto; max-height: 480px; padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--muted); font-size: 13px; line-height: 1.5; tab-size: 2; }
.plugin-body[data-view="card"] pre.github-code { overflow: hidden; max-height: calc(6 * 1.5em + 24px); }
.plugin-body pre.github-readme { white-space: pre-wrap; }
.github-image { aspect-ratio: 1.91 / 1; overflow: hidden; border-radius: 12px; background: var(--muted); }
.plugin-body .github-image img { height: 100%; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const image = b.attachments.find((a) => a.type === "image");
    return html`<article class="github">
      ${head(b, m)}
      <h3 class="github-title" dir="auto">${b.title}</h3>
      ${chips(m)}
      ${m.code ? html`<pre class="github-code"><code>${view === "detail" ? m.code : lines(m.code, 20)}</code></pre>`
        : b.text && (view === "card" || m.kind === "repo" || !m.content) && html`<p class="text" dir="auto">${b.text}</p>`}
      ${view === "detail" && (m.content ? renderArticle(m.content, b.attachments) : m.readme && html`<pre class="github-code github-readme">${m.readme}</pre>`)}
      ${image && (view === "card" || !m.content) && html`<div class="github-image"><img src="${mediaSrc(image)}" alt="" width="1200" height="628" loading="lazy" /></div>`}
      ${metrics(b, m)}
    </article>`;
  },
} satisfies Plugin;
