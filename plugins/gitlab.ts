import { blocks, definePlugin, type IconName, type Item, type MetricItem, type PublicContext } from "bookmarkio";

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

type Parsed = { project: string; kind: Meta["kind"]; n?: string };

/** gitlab.com/<group…>/<project>[/-/(issues|merge_requests)/<n>] */
function parse(url: URL): Parsed | undefined {
  if (url.hostname !== "gitlab.com" && url.hostname !== "www.gitlab.com") return;
  const [path = "", rest = ""] = url.pathname.replace(/\/+$/, "").slice(1).split("/-/");
  const segments = path.split("/").filter(Boolean);
  if (segments.length < 2) return;
  const sub = rest.match(/^(issues|merge_requests)\/(\d+)$/);
  if (rest && !sub) return;
  return {
    project: segments.join("/"),
    kind: sub?.[1] === "issues" ? "issue" : sub ? "merge_request" : "project",
    n: sub?.[2],
  };
}

const canonicalUrl = (p: Parsed) =>
  `${origin}/${p.project}${p.n ? `/-/${p.kind === "issue" ? "issues" : "merge_requests"}/${p.n}` : ""}`;

const fallbackId = (p: Parsed) => `${p.kind}:${p.project}${p.n ? `#${p.n}` : ""}`;

async function readApi(p: Parsed, ctx: PublicContext): Promise<Item<Meta>> {
  const base = `projects/${encodeURIComponent(p.project)}`;
  if (!p.n) {
    const r = await ctx.json<any>(`${origin}/api/v4/${base}`);
    const readme = URL.parse(r.readme_url ?? "");
    const raw = readme?.origin === origin ? readme.href.replace("/-/blob/", "/-/raw/") : undefined;
    const source = raw ? await ctx.text(raw, { signal: AbortSignal.timeout(4000) }).catch(() => "") : "";
    const rich = source && raw ? ctx.article(source, readme!.href, { imageBase: raw }) : undefined;
    const meta: Meta = {
      content: rich?.content,
      kind: "project",
      project: r.path_with_namespace,
      description: r.description ?? undefined,
      stars: r.star_count,
      forks: r.forks_count,
      topics: r.topics ?? r.tag_list ?? [],
      activity: r.last_activity_at,
    };
    const nsName: string | undefined = r.namespace?.full_path;
    return {
      externalId: `project:${r.id}`,
      url: r.web_url,
      title: r.name,
      author: nsName,
      creator: nsName ? { name: nsName, url: r.namespace?.web_url } : undefined,
      site: { name: "GitLab" },
      createdAt: r.created_at,
      text: [meta.description, source].filter(Boolean).join("\n\n"),
      attachments: rich?.attachments ?? [],
      meta,
    };
  }
  const r = await ctx.json<any>(`${origin}/api/v4/${base}/${p.kind === "issue" ? "issues" : "merge_requests"}/${p.n}`);
  const rich = ctx.article(r.description ?? "", r.web_url);
  const meta: Meta = {
    content: rich.content,
    kind: p.kind,
    project: p.project,
    description: r.description ?? undefined,
    state: r.state,
    labels: r.labels ?? [],
    comments: r.user_notes_count,
    activity: r.updated_at,
  };
  const username: string | undefined = r.author?.username;
  return {
    externalId: `${p.kind}:${r.id}`,
    url: r.web_url,
    title: r.title,
    author: username,
    creator: username
      ? { name: r.author?.name || username, handle: username, url: r.author?.web_url, avatar: r.author?.avatar_url }
      : undefined,
    site: { name: "GitLab" },
    createdAt: r.created_at,
    text: [r.title, meta.description].filter(Boolean).join("\n\n"),
    attachments: rich.attachments,
    meta,
  };
}

function stateIndicator(kind: Meta["kind"], state?: string): { icon: IconName; tone: "green" | "purple" | "red" | "muted" } | undefined {
  if (!state) return;
  if (kind === "issue") {
    return state === "opened" ? { icon: "issue-open", tone: "green" } : { icon: "issue-closed", tone: "red" };
  }
  if (kind === "merge_request") {
    if (state === "opened") return { icon: "git-pull", tone: "green" };
    if (state === "merged") return { icon: "git-merge", tone: "purple" };
    if (state === "closed") return { icon: "git-closed", tone: "red" };
    return { icon: "git-draft", tone: "muted" };
  }
}

export default definePlugin<Meta>({
  id: "gitlab",
  name: "GitLab",
  site: origin,
  match(url) {
    const p = parse(url);
    return p ? { externalId: fallbackId(p), url: canonicalUrl(p) } : undefined;
  },
  async read(url, ctx) {
    const p = parse(url);
    if (!p) return;
    try {
      return await readApi(p, ctx);
    } catch {
      const page = await ctx.page();
      return ctx.fallback<Meta>({
        externalId: fallbackId(p),
        url: canonicalUrl(p),
        site: { name: "GitLab" },
        attachments: [],
        meta: { kind: p.kind, project: p.project, description: page.description },
      });
    }
  },
  render(b, view) {
    const m = b.meta;
    const chipList = m.kind === "project" ? m.topics : m.labels;
    const indicator = stateIndicator(m.kind, m.state);
    const timestamp = m.activity ?? b.createdAt;
    const metrics: MetricItem[] = [
      ...(m.stars != null ? [{ icon: "star" as const, value: m.stars, label: "stars" }] : []),
      ...(m.forks != null ? [{ icon: "fork" as const, value: m.forks, label: "forks" }] : []),
      ...(m.comments != null ? [{ icon: "reply" as const, value: m.comments, label: "comments" }] : []),
      ...(b.author ? [{ avatar: b.creator?.avatar, label: b.author, url: b.creator?.url }] : []),
      ...(timestamp ? [{ time: timestamp }] : []),
    ];
    return {
      blocks: blocks(
        m.kind !== "project" && {
          kind: "header",
          icon: indicator?.icon,
          iconTone: indicator?.tone,
          site: { name: m.project },
          badge: m.state,
        },
        { kind: "title", text: b.title ?? m.project },
        m.description && (m.kind === "project" || view === "card" || !m.content) && {
          kind: "text",
          content: m.description,
          clamp: view === "card" ? 3 : undefined,
        },
        view === "detail" && m.content && { kind: "article", html: m.content },
        chipList && chipList.length > 0 && {
          kind: "chips",
          items: chipList.map((label) => ({ label })),
          singleLine: view === "card",
        },
        metrics.length > 0 && { kind: "metrics", items: metrics },
      ),
    };
  },
});
