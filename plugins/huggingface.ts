import { z } from "zod";
import { articleText, blocks, definePlugin, type Block, type ChipItem, type IconName, type MetricItem } from "bookmarkio";

type Kind = "model" | "dataset" | "space";
export type Meta = {
  kind: Kind;
  task?: string; // pipeline_tag; a dataset's first task category
  library?: string; // library_name; a Space's SDK
  license?: string;
  likes?: number;
  downloads?: number; // last 30 days
  updatedAt?: string;
  tags: string[];
  stage?: string; // a Space's runtime stage, lower case
  content?: string;
  lead?: string;
  card?: { text: string; kind?: "code" | "heading" }[];
};

// First path segments that are site pages, not model owners.
const RESERVED = new Set(
  "docs blog pricing settings models datasets spaces papers collections organizations posts learn tasks login join logout enterprise chat new new-dataset new-space inference-endpoints inference api search notifications privacy terms-of-service changelog about careers brand mcp".split(" "),
);
const PREFIX: Record<Kind, string> = { model: "", dataset: "datasets/", space: "spaces/" };

/** Models at /<org>/<name> or legacy /<name>, datasets at /datasets/<org>/<name>, Spaces at /spaces/<org>/<name>; any subpage. */
function repo(url: URL) {
  if (!/^(?:www\.)?huggingface\.co$/.test(url.hostname)) return;
  const parts = url.pathname.split("/").filter(Boolean);
  const kind: Kind = parts[0] === "datasets" ? "dataset" : parts[0] === "spaces" ? "space" : "model";
  const id = kind !== "model" ? parts.length >= 3 && parts.slice(1, 3).join("/") : !RESERVED.has(parts[0] ?? "") && parts.slice(0, 2).join("/");
  if (id && /^[\w.-]+(?:\/[\w.-]+)?$/.test(id)) return { kind, id };
}

const api = z.object({
  id: z.string(),
  author: z.string().optional(),
  pipeline_tag: z.string().optional(),
  library_name: z.string().optional(),
  sdk: z.string().optional(),
  tags: z.array(z.string()).default([]),
  likes: z.number().optional(),
  downloads: z.number().optional(),
  lastModified: z.string().optional(),
  createdAt: z.string().optional(),
  runtime: z.object({ stage: z.string() }).optional(),
});

const KIND_ICON: Record<Kind, IconName> = { model: "package", dataset: "list", space: "globe" };

function stageTone(stage?: string): "green" | "orange" | "red" | "muted" | undefined {
  if (!stage) return;
  if (stage === "running") return "green";
  if (["building", "app_starting", "running_building", "running_app_starting"].includes(stage)) return "orange";
  if (stage.endsWith("error")) return "red";
  return "muted";
}

export default definePlugin<Meta>({
  id: "huggingface",
  name: "Hugging Face",
  site: "https://huggingface.co",
  match(url) {
    const r = repo(url);
    return r ? { externalId: PREFIX[r.kind] + r.id, url: `https://huggingface.co/${PREFIX[r.kind]}${r.id}` } : undefined;
  },
  async read(url, ctx) {
    const r = repo(url);
    if (!r) return;
    const base = `https://huggingface.co/${PREFIX[r.kind]}`;
    const [info, md] = await Promise.allSettled([
      ctx.fetch(`https://huggingface.co/api/${r.kind}s/${r.id}`).then(async (res) => (res.ok ? api.parse(await res.json()) : res.status)),
      ctx.text(`${base}${r.id}/raw/main/README.md`).catch(() => ""),
    ]);
    // The Hub answers 401 for a repo that does not exist, so both mean "not a repo".
    if (info.status === "fulfilled" && (info.value === 401 || info.value === 404)) return;
    if (info.status === "rejected" || typeof info.value === "number") {
      const page = await ctx.page();
      const text = page.description ?? "";
      return ctx.fallback<Meta>({
        externalId: PREFIX[r.kind] + r.id,
        url: base + r.id,
        text,
        site: { name: "Hugging Face" },
        attachments: [],
        meta: { kind: r.kind, tags: [], lead: text },
      });
    }
    const d = info.value;
    const tag = (key: string) => d.tags.find((t) => t.startsWith(`${key}:`))?.slice(key.length + 1);
    const task = d.pipeline_tag ?? tag("task_categories");
    const library = d.library_name ?? d.sdk;
    const source = md.status === "fulfilled" ? md.value.replace(/^\s*---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "") : "";
    const rich = ctx.article(source, `${base}${d.id}/blob/main/`, { imageBase: `${base}${d.id}/resolve/main/` });
    const author = d.author ?? d.id.split("/")[0];
    const meta: Meta = {
      kind: r.kind,
      task,
      library,
      license: tag("license"),
      likes: d.likes,
      downloads: d.downloads,
      updatedAt: d.lastModified,
      tags: d.tags.filter((t) => !t.includes(":") && t !== task && t !== library),
      stage: d.runtime?.stage.toLowerCase(),
      content: rich.content,
      lead: articleText(rich.content, "p") || rich.text,
    };
    return {
      externalId: PREFIX[r.kind] + d.id,
      url: base + d.id,
      title: d.id,
      author,
      creator: author ? { name: author, url: `https://huggingface.co/${author}` } : undefined,
      site: { name: "Hugging Face" },
      createdAt: d.createdAt,
      text: [d.id, task, rich.text].filter(Boolean).join("\n\n"),
      attachments: rich.attachments,
      meta,
    };
  },
  render(b, view) {
    const m = b.meta;
    const t = b.title ?? b.externalId;
    const [owner, name] = t.includes("/") ? [b.author ?? t.split("/")[0], t.split("/").pop()] : [undefined, t];
    const chipItems: ChipItem[] = [
      ...(m.task ? [{ label: m.task, tone: "blue" as const }] : []),
      ...(m.library ? [{ label: m.library }] : []),
      ...(m.license ? [{ label: m.license }] : []),
      ...(m.tags ?? []).slice(0, view === "card" ? 3 : 12).map((label) => ({ label })),
    ];
    const metrics: MetricItem[] = [
      ...(m.likes != null ? [{ icon: "heart" as const, value: m.likes, label: "likes" }] : []),
      ...(m.downloads != null ? [{ icon: "download" as const, value: m.downloads, label: "downloads last month" }] : []),
      ...(m.updatedAt ? [{ icon: "refresh" as const, time: m.updatedAt, label: "Updated" }] : []),
    ];
    const lead = m.lead ?? m.card?.find((c) => !c.kind && !/^(?:[-*+]|\d+\.)\s/.test(c.text))?.text;
    const legacyCard: Block[] = !m.content && m.card?.length
      ? m.card.map((c) => (c.kind === "code" ? { kind: "code" as const, code: c.text } : { kind: "text" as const, content: c.text }))
      : [];
    return {
      blocks: blocks(
        {
          kind: "header",
          icon: KIND_ICON[m.kind],
          iconTone: stageTone(m.stage),
          site: { name: owner ?? "Hugging Face" },
          badge: m.stage ?? m.kind,
        },
        { kind: "title", text: name ?? t },
        chipItems.length > 0 && { kind: "chips", items: chipItems, singleLine: view === "card" },
        view === "card"
          ? lead && { kind: "text", content: lead, clamp: 3 }
          : m.content && { kind: "article", html: m.content },
        ...(view === "detail" ? legacyCard : []),
        metrics.length > 0 && { kind: "metrics", items: metrics },
      ),
    };
  },
});
