import {
  blocks,
  definePlugin,
  mediaSrc,
  type Block,
  type ChipItem,
  type IconName,
  type Item,
  type MetricItem,
  type PublicContext,
} from "bookmarkio";

type Kind = "repo" | "issue" | "pull" | "release" | "gist";
type Label = { name: string; color: string };
type Tone = "default" | "muted" | "green" | "purple" | "red" | "orange" | "blue";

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

const RESERVED = new Set(
  "about apps collections customer-stories enterprise events explore features login marketplace notifications orgs pricing readme security settings site sponsors topics trending users".split(" "),
);

function link(url: URL): Link | undefined {
  if (url.hostname === "gist.github.com") {
    const [, owner, hex] = /^\/(?:([\w-]+)\/)?([0-9a-f]{20,32})\/?$/i.exec(url.pathname) ?? [];
    const id = hex?.toLowerCase();
    return id ? { kind: "gist", id: "gist:" + id, url: `https://gist.github.com/${id}`, api: `/gists/${id}`, owner } : undefined;
  }
  if (url.hostname !== "github.com" && url.hostname !== "www.github.com") return;
  const [, owner, name, rest = ""] = /^\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(\/.*)?$/.exec(url.pathname) ?? [];
  if (!owner || !name || RESERVED.has(owner.toLowerCase())) return;
  const repo = `${owner}/${name}`;
  const key = repo.toLowerCase();
  const base = { owner, repo };
  if (/^\/?$/.test(rest)) return { ...base, kind: "repo", id: key, url: `https://github.com/${repo}`, api: `/repos/${repo}` };
  const [, section, n] = /^\/(issues|pull)\/(\d+)(\/[\w-]*)?\/?$/.exec(rest) ?? [];
  if (n) return { ...base, kind: section === "pull" ? "pull" : "issue", id: `${key}#${n}`, url: `https://github.com/${repo}/${section}/${n}`, api: `/repos/${repo}/issues/${n}` };
  const tag = /^\/releases\/tag\/(.+?)\/?$/.exec(rest)?.[1];
  if (tag) return { ...base, kind: "release", id: `${key}@${decodeURIComponent(tag)}`, url: `https://github.com/${repo}/releases/tag/${tag}`, api: `/repos/${repo}/releases/tags/${tag}` };
}

const lines = (text: string | undefined, n: number) => text?.split("\n").slice(0, n).join("\n");

const userCreator = (u?: { login?: string; html_url?: string; avatar_url?: string }) =>
  u?.login ? { name: u.login, handle: u.login, url: u.html_url ?? `https://github.com/${u.login}`, avatar: u.avatar_url } : undefined;

function buildItem(l: Link, d: any, ctx: PublicContext, readme?: string): Item<Meta> {
  const at = { externalId: l.id, url: l.url, site: { name: "GitHub" } };
  if (l.kind === "repo") {
    const branch = encodeURIComponent(d.default_branch ?? "main");
    const rich = ctx.article(readme ?? "", `${l.url}/blob/${branch}/`, { imageBase: `https://raw.githubusercontent.com/${l.repo}/${branch}/` });
    return {
      ...at,
      title: d.name,
      text: d.description ?? "",
      author: d.owner?.login,
      creator: userCreator(d.owner),
      createdAt: d.created_at,
      attachments: rich.attachments,
      meta: {
        kind: "repo",
        repo: d.full_name,
        avatar: d.owner?.avatar_url,
        language: d.language ?? undefined,
        stars: d.stargazers_count,
        forks: d.forks_count,
        issues: d.open_issues_count,
        license: d.license?.spdx_id !== "NOASSERTION" ? d.license?.spdx_id : undefined,
        topics: d.topics,
        pushedAt: d.pushed_at,
        readme: readme?.trim(),
        content: rich.content,
      },
    };
  }
  if (l.kind === "release") {
    const rich = ctx.article(d.body ?? "", l.url);
    return {
      ...at,
      title: d.name || d.tag_name,
      text: d.body ?? "",
      author: d.author?.login,
      creator: userCreator(d.author),
      createdAt: d.published_at ?? d.created_at,
      attachments: rich.attachments,
      meta: { kind: "release", repo: l.repo, avatar: d.author?.avatar_url, tag: d.tag_name, content: rich.content },
    };
  }
  if (l.kind === "gist") {
    const files = Object.values(d.files ?? {}) as { filename: string; content?: string }[];
    const code = files[0]?.content;
    return {
      ...at,
      title: d.description || files[0]?.filename,
      text: files.map((f) => f.content).filter(Boolean).join("\n\n"),
      author: d.owner?.login,
      creator: userCreator(d.owner),
      createdAt: d.created_at,
      meta: { kind: "gist", repo: d.owner?.login, avatar: d.owner?.avatar_url, files: files.map((f) => f.filename), code },
    };
  }
  const pull = d.pull_request;
  const rich = ctx.article(d.body ?? "", at.url);
  return {
    ...at,
    url: `https://github.com/${l.repo}/${pull ? "pull" : "issues"}/${d.number}`,
    title: d.title,
    text: d.body ?? "",
    author: d.user?.login,
    creator: userCreator(d.user),
    createdAt: d.created_at,
    attachments: rich.attachments,
    meta: {
      content: rich.content,
      kind: pull ? "pull" : "issue",
      repo: l.repo,
      avatar: d.user?.avatar_url,
      number: d.number,
      comments: d.comments,
      state: pull?.merged_at ? "merged" : d.state === "closed" ? "closed" : d.draft ? "draft" : "open",
      labels: (d.labels ?? []).map((x: Label) => ({ name: x.name, color: x.color })),
    },
  };
}

const LANGUAGES: Record<string, string> = {
  TypeScript: "3178c6", JavaScript: "f1e05a", Python: "3572a5", Rust: "dea584", Go: "00add8", Java: "b07219", Kotlin: "a97bff", Swift: "f05138",
  C: "555555", "C++": "f34b7d", "C#": "178600", Ruby: "701516", PHP: "4f5d95", Shell: "89e051", HTML: "e34c26", CSS: "663399", Zig: "ec915c",
  Dart: "00b4ab", Vue: "41b883", Lua: "000080", "Jupyter Notebook": "da5b0b", Nix: "7e7eff", Elixir: "6e4a7e", Haskell: "5e5086",
};

function stateIndicator(kind: Kind, state = "open"): { icon: IconName; tone: Tone } | undefined {
  if (kind === "issue") {
    return state === "closed" ? { icon: "issue-closed", tone: "purple" } : { icon: "issue-open", tone: "green" };
  }
  if (kind === "pull") {
    if (state === "merged") return { icon: "git-merge", tone: "purple" };
    if (state === "closed") return { icon: "git-closed", tone: "red" };
    if (state === "draft") return { icon: "git-draft", tone: "muted" };
    return { icon: "git-pull", tone: "green" };
  }
  if (kind === "release") return { icon: "tag", tone: "default" };
}

export default definePlugin<Meta>({
  id: "github",
  name: "GitHub",
  site: "https://github.com",
  match(url) {
    const l = link(url);
    return l ? { externalId: l.id, url: l.url } : undefined;
  },
  async read(url, ctx) {
    const l = link(url);
    if (!l) return;
    // Unauthenticated: 60 requests an hour, so any failure (403/429 included) leaves the page's own preview.
    const apiJson = (path: string) =>
      ctx.json(`https://api.github.com${path}`, undefined, { headers: { Accept: "application/vnd.github+json" } }).catch(() => undefined);
    const apiRaw = (path: string) =>
      ctx.text(`https://api.github.com${path}`, { headers: { Accept: "application/vnd.github.raw" } }).catch(() => undefined);
    const [d, readme] = await Promise.all([apiJson(l.api), l.kind === "repo" ? apiRaw(`${l.api}/readme`) : undefined]);
    if (d) return buildItem(l, d, ctx, readme);
    const page = await ctx.page();
    const author = page.author ?? l.owner;
    return ctx.fallback<Meta>({
      externalId: l.id,
      url: l.url,
      author,
      creator: author ? { name: author, handle: author, url: `https://github.com/${author}` } : undefined,
      site: { name: "GitHub" },
      meta: { kind: l.kind, repo: l.repo },
    });
  },
  render(b, view) {
    const m = b.meta;
    const image = b.attachments.find((a) => a.type === "image");
    const indicator = stateIndicator(m.kind, m.state);
    const where = m.kind === "repo" || m.kind === "gist" ? b.author : m.repo;
    const avatar = b.creator?.avatar ?? m.avatar;

    const header: Block | undefined = indicator
      ? {
          kind: "header",
          icon: indicator.icon,
          iconTone: indicator.tone,
          site: where ? { name: where } : undefined,
          subtitle: m.number ? `#${m.number}` : undefined,
          badge: m.kind === "release" ? m.tag : m.state,
        }
      : where
        ? { kind: "header", site: { name: where, icon: avatar } }
        : undefined;

    const chipItems: ChipItem[] =
      m.labels?.map((l) => ({ label: l.name, color: l.color })) ??
      m.topics?.map((t) => ({ label: t })) ??
      m.files?.map((f) => ({ label: f, mono: true })) ??
      (m.tag && !header ? [{ label: m.tag, mono: true }] : []);

    const metrics: MetricItem[] = [
      ...(m.kind !== "repo" && m.kind !== "gist" && b.author
        ? [{ avatar, label: b.author, url: b.creator?.url }]
        : []),
      ...(m.language ? [{ dot: LANGUAGES[m.language] ?? "8b8b8b", label: m.language }] : []),
      ...(m.stars !== undefined ? [{ icon: "star" as const, value: m.stars, label: "Stars" }] : []),
      ...(m.forks !== undefined ? [{ icon: "fork" as const, value: m.forks, label: "Forks" }] : []),
      ...(m.issues !== undefined ? [{ icon: "issue-open" as const, value: m.issues, label: "Open issues" }] : []),
      ...(m.license ? [{ icon: "license" as const, label: m.license }] : []),
      ...(m.comments !== undefined ? [{ icon: "reply" as const, value: m.comments, label: "Comments" }] : []),
      ...(m.kind === "repo"
        ? m.pushedAt ? [{ icon: "commit" as const, time: m.pushedAt, label: "Last push" }] : []
        : b.createdAt ? [{ time: b.createdAt }] : []),
    ];

    return {
      blocks: blocks(
        header,
        { kind: "title", text: b.title ?? b.externalId },
        chipItems.length > 0 && { kind: "chips", items: chipItems, singleLine: view === "card" },
        m.code
          ? { kind: "code", code: (view === "detail" ? m.code : lines(m.code, 20)) ?? "", copyable: view === "detail", maxLines: view === "card" ? 6 : undefined }
          : b.text && (view === "card" || m.kind === "repo" || !m.content) && {
              kind: "text",
              content: b.text,
              clamp: view === "card" ? 3 : undefined,
            },
        view === "detail" && (m.content
          ? { kind: "article", html: m.content }
          : m.readme && { kind: "code", code: m.readme, wrap: true }),
        image && (view === "card" || !m.content) && {
          kind: "media",
          items: [{
            type: "image",
            src: mediaSrc(image),
            width: image.width ?? 1200,
            height: image.height ?? 628,
            aspect: 1.91,
            alt: image.alt ?? "",
          }],
        },
        metrics.length > 0 && { kind: "metrics", items: metrics },
      ),
    };
  },
});
