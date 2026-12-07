import { z } from "zod";
import { html, type Item, type LinkMeta, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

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
  card: { text: string; kind?: "code" | "heading" }[]; // the README's opening blocks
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

/** Front matter dropped; headings and prose as plain text (links to their text, images, HTML and tables gone), fences as code; about 1500 characters. */
export function readme(md: string) {
  const blocks: Meta["card"] = [];
  let size = 0;
  for (const [i, part] of md.replace(/^\s*---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "").split(/^\s*```.*$/m).entries()) {
    const found = i % 2 ? [{ text: part.replace(/^\n+|\s+$/g, ""), kind: "code" as const }] : part
      .replace(/<!--[\s\S]*?-->|<[^>]+>|!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/^#+[ \t]*(.*)$/gm, "\n\n#$1\n\n")
      .split(/\n\s*\n/)
      .map((p) => p.trim().replace(/\*\*|__/g, "").replace(/\s*\n\s*(?!\s*(?:[-*+]|\d+\.)\s)/g, " "))
      .filter((p) => p && p !== "#" && !p.startsWith("|"))
      .map((p) => (p.startsWith("#") ? { text: p.slice(1), kind: "heading" as const } : { text: p }));
    for (const b of found) {
      if (size > 1500 || !b.text) continue;
      blocks.push(b);
      size += b.text.length;
    }
  }
  return blocks;
}

const get = (href: string) => fetchPublic(href, { headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8000) });

async function fromUrl(url: URL, page: LinkMeta): Promise<Item | undefined> {
  const r = repo(url);
  if (!r) return;
  const base = `https://huggingface.co/${PREFIX[r.kind]}`;
  const [info, md] = await Promise.allSettled([
    get(`https://huggingface.co/api/${r.kind}s/${r.id}`).then(async (res) => (res.ok ? api.parse(await res.json()) : res.status)),
    get(`${base}${r.id}/raw/main/README.md`).then((res) => (res.ok ? res.text() : "")),
  ]);
  // The Hub answers 401 for a repo that does not exist, so both mean "not a repo".
  if (info.status === "fulfilled" && (info.value === 401 || info.value === 404)) return;
  if (info.status === "rejected" || typeof info.value === "number") {
    const text = page.description ?? "";
    return { externalId: PREFIX[r.kind] + r.id, url: base + r.id, title: page.title, text, meta: { kind: r.kind, tags: [], card: text ? [{ text }] : [] } satisfies Meta };
  }
  const d = info.value;
  const tag = (key: string) => d.tags.find((t) => t.startsWith(`${key}:`))?.slice(key.length + 1);
  const task = d.pipeline_tag ?? tag("task_categories");
  const library = d.library_name ?? d.sdk;
  const card = readme(md.status === "fulfilled" ? md.value : "");
  const meta: Meta = {
    kind: r.kind, task, library, license: tag("license"), likes: d.likes, downloads: d.downloads, updatedAt: d.lastModified,
    tags: d.tags.filter((t) => !t.includes(":") && t !== task && t !== library),
    stage: d.runtime?.stage.toLowerCase(), card,
  };
  return {
    externalId: PREFIX[r.kind] + d.id, url: base + d.id, title: d.id, author: d.author ?? d.id.split("/")[0], createdAt: d.createdAt,
    text: [d.id, task, ...card.map((b) => b.text)].filter(Boolean).join("\n\n"), meta,
  };
}

const ICONS = {
  model: ["M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z", "m3.3 7 8.7 5 8.7-5", "M12 22V12"],
  dataset: ["M3 5a9 3 0 1 0 18 0a9 3 0 1 0-18 0", "M3 5v14a9 3 0 0 0 18 0V5", "M3 12a9 3 0 0 0 18 0"],
  space: ["M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z", "m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z", "M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0", "M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"],
  likes: ["M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"],
  downloads: ["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "m7 10 5 5 5-5", "M12 15V3"],
  updated: ["M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5", "M12 7v5l4 2"],
  license: ["m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z", "m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z", "M7 21h10", "M12 3v18", "M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2"],
};
const icon = (name: keyof typeof ICONS, label?: string) =>
  html`<svg class="icon" viewBox="0 0 24 24" ${label ? html`role="img" aria-label="${label}"` : html`aria-hidden="true"`}>${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat();
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const count = (name: "likes" | "downloads", n: number | undefined, label: string) =>
  n != null && html`<span title="${full.format(n)} ${label}">${icon(name, label)}<b>${compact.format(n)}</b></span>`;

export default {
  id: "huggingface",
  name: "Hugging Face",
  site: "https://huggingface.co",
  fromUrl,
  css: `
.hf-repo > * + * { margin-top: 8px; }
.plugin-body[data-view="detail"] .hf-repo > * + * { margin-top: 12px; }
.plugin-body .hf-title { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 15px; font-weight: 600; }
.plugin-body[data-view="detail"] .hf-title { font-size: 20px; }
.hf-title > span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.plugin-body[data-view="detail"] .hf-title > span { white-space: normal; overflow-wrap: anywhere; }
.hf-title .meta { font-size: inherit; font-weight: 400; }
.plugin-body .hf-title .icon { flex: none; color: var(--muted-foreground); }
.hf-stage { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--muted-foreground); }
.hf-stage[data-stage="running"] { background: oklch(0.7 0.17 150); }
.hf-stage[data-stage="building"], .hf-stage[data-stage="app_starting"], .hf-stage[data-stage="running_building"], .hf-stage[data-stage="running_app_starting"] { background: oklch(0.78 0.16 75); }
.hf-stage[data-stage$="error"] { background: oklch(0.63 0.22 25); }
.plugin-body .hf-chips { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; list-style: none; padding: 0; }
.plugin-body[data-view="card"] .hf-chips { flex-wrap: nowrap; overflow: hidden; padding-inline-end: var(--row-actions, 0px); }
.hf-chips li { display: inline-flex; align-items: center; gap: 4px; flex: none; padding: 0 8px; border-radius: 6px; background: var(--muted); color: var(--muted-foreground); font-size: 12px; line-height: 20px; white-space: nowrap; }
.plugin-body .hf-chips li:first-child { color: var(--foreground); }
.plugin-body .hf-chips .icon { width: 12px; height: 12px; }
.plugin-body[data-view="card"] .hf-repo .text { -webkit-line-clamp: 3; }
.hf-card { max-width: 72ch; line-height: 1.6; }
.hf-card > * + * { margin-top: 0.75em; }
.plugin-body .hf-card h4 { margin-top: 1.25em; font-size: 15px; font-weight: 600; }
.plugin-body .hf-card pre { overflow: auto; max-height: 360px; padding: 8px 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--muted); font-family: var(--font-mono); font-size: 13px; line-height: 1.5; white-space: pre; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const t = b.title ?? "";
    const [owner, name] = t.includes("/") ? [b.author, t.split("/").pop()] : [undefined, t];
    const title = html`<h3 class="hf-title" dir="auto">${icon(m.kind, m.kind)}<span>${owner && html`<span class="meta">${owner}/</span>`}${name}</span>${m.stage && html`<span class="hf-stage" data-stage="${m.stage}" role="img" aria-label="${m.stage}" title="${m.stage}"></span>`}</h3>`;
    const chips = [m.task, m.library, m.license && html`${icon("license", "License")}${m.license}`, ...m.tags.slice(0, view === "card" ? 3 : 12)].filter(Boolean);
    const metrics = html`<p class="metrics">
      ${count("likes", m.likes, "likes")}${count("downloads", m.downloads, "downloads last month")}
      ${m.updatedAt && html`<span>${icon("updated", "Updated")}<time datetime="${m.updatedAt}">${day.format(new Date(m.updatedAt))}</time></span>`}
    </p>`;
    const lead = m.card.find((c) => !c.kind && !/^(?:[-*+]|\d+\.)\s/.test(c.text));
    return html`<article class="hf-repo">
      ${title}
      ${chips.length > 0 && html`<ul class="hf-chips">${chips.map((c) => html`<li>${c}</li>`)}</ul>`}
      ${view === "card"
        ? lead && html`<p class="text" dir="auto">${lead.text}</p>`
        : m.card.length > 0 && html`<div class="hf-card" dir="auto">${m.card.map((c) => (c.kind === "code" ? html`<pre><code>${c.text}</code></pre>` : c.kind === "heading" ? html`<h4>${c.text}</h4>` : html`<p class="text">${c.text}</p>`))}</div>`}
      ${metrics}
    </article>`;
  },
} satisfies Plugin;
