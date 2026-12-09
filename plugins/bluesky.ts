import { html, mediaSrc, type Attachment, type Bookmark, type Html, type Item, type LinkMeta, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

// Bluesky's AppView returns open-union views (`$type`); fields vary by embed kind.
type Raw = Record<string, any>;
type Author = { name: string; handle: string; avatar?: string; verified: boolean };
type Entity = { start: number; end: number; kind: "link" | "mention" | "hashtag"; url: string };
type Media = { attachment: number; type: "photo" | "video"; poster?: string; videoAttachment?: number; width?: number; height?: number; alt?: string };
type Post = {
  quoted?: Post; // One level of quoting, with media indexed into the same attachments.
  id: string; url: string; author: Author; text: string; createdAt: string;
  counts: { replies?: number; reposts?: number; likes?: number; quotes?: number };
  media: Media[]; entities: Entity[]; language?: string; replyingTo?: string;
  card?: { title?: string; description?: string; image?: string; url?: string };
};
export type Meta = Omit<Post, "id" | "url" | "createdAt"> & {
  // Entity offsets are UTF-16 indices into each post's own text, as in X's Meta.
  replies?: (Post & { parent: string })[];
  parents?: Post[]; // Ancestors in a mixed-author conversation, root to direct parent.
  thread?: Post[]; // Other posts in the author's self-reply chain, in reading order.
  threadIndex?: number; // Zero-based position of the focal post in the full chain.
};
type View = "card" | "detail";

const API = "https://public.api.bsky.app/xrpc/";
const POST_PATH = /^\/profile\/([^/]+)\/post\/([a-z0-9]+)\/?$/i;
const web = (url?: string) => (url && /^https?:\/\//i.test(url) ? url : undefined);
const postUrl = (uri: string, handle: string) => `https://bsky.app/profile/${handle}/post/${uri.split("/").pop()}`;

async function api(method: string, params: Record<string, string>, signal: AbortSignal) {
  const res = await fetchPublic(`${API}${method}?${new URLSearchParams(params)}`, { headers: { "User-Agent": "bookmarkest" }, signal });
  if (!res.ok) throw new Error(`Bluesky ${method}: HTTP ${res.status}`);
  return (await res.json()) as Raw;
}

const author = (a: Raw): Author =>
  ({ name: a.displayName || a.handle, handle: a.handle, avatar: a.avatar, verified: a.verification?.verifiedStatus === "valid" });

/** Facets index UTF-8 bytes; the views slice JavaScript strings. */
function entities(text: string, facets: Raw[] = []): Entity[] {
  const bytes = new TextEncoder().encode(text);
  const at = (byte: number) => new TextDecoder().decode(bytes.subarray(0, byte)).length;
  return facets.flatMap((f): Entity[] => {
    const x = f.features?.[0] ?? {};
    const [kind, url]: [Entity["kind"]?, string?] = x.$type === "app.bsky.richtext.facet#link" ? ["link", x.uri]
      : x.$type === "app.bsky.richtext.facet#mention" ? ["mention", `https://bsky.app/profile/${x.did}`]
      : x.$type === "app.bsky.richtext.facet#tag" ? ["hashtag", `https://bsky.app/hashtag/${encodeURIComponent(x.tag)}`]
      : [];
    return kind && url ? [{ start: at(f.index.byteStart), end: at(f.index.byteEnd), kind, url }] : [];
  }).sort((a, b) => a.start - b.start);
}

/** A postView (thread node) or a viewRecord (quoted post): the record is `record` or `value`, the embed `embed` or `embeds[0]`. */
function post(v: Raw, attachments: Attachment[], nested = false): Post {
  const r = v.record ?? v.value ?? {};
  const p: Post = { id: v.uri, url: postUrl(v.uri, v.author.handle), author: author(v.author), text: r.text ?? "", createdAt: r.createdAt,
    counts: { replies: v.replyCount, reposts: v.repostCount, likes: v.likeCount, quotes: v.quoteCount },
    media: [], entities: entities(r.text ?? "", r.facets), language: r.langs?.[0] };
  let e = v.embed ?? v.embeds?.[0];
  let quote = e?.$type === "app.bsky.embed.record#view" ? e.record : undefined;
  if (e?.$type === "app.bsky.embed.recordWithMedia#view") [quote, e] = [e.record?.record, e.media];
  for (const i of e?.images ?? []) {
    p.media.push({ attachment: attachments.push({ type: "image", url: i.fullsize }) - 1, type: "photo", width: i.aspectRatio?.width, height: i.aspectRatio?.height, alt: i.alt || undefined });
  }
  if (e?.$type === "app.bsky.embed.video#view" && (e.thumbnail || e.playlist)) {
    const attachment = e.thumbnail ? attachments.push({ type: "image", url: e.thumbnail }) - 1 : -1;
    const videoAttachment = e.playlist ? attachments.push({ type: "video", url: p.url }) - 1 : undefined;
    p.media.push({ attachment, videoAttachment, type: "video", poster: e.thumbnail, width: e.aspectRatio?.width, height: e.aspectRatio?.height, alt: e.alt || undefined });
  }
  if (e?.external) p.card = { title: e.external.title, description: e.external.description, image: e.external.thumb, url: e.external.uri };
  if (!nested && quote?.$type === "app.bsky.embed.record#viewRecord") p.quoted = post(quote, attachments, true);
  return p;
}

const attributed = (p: Post) => `${p.author.name} (@${p.author.handle}): ${p.text}`;

async function read(actor: string, rkey: string): Promise<Item> {
  const signal = AbortSignal.timeout(8000);
  const did = actor.startsWith("did:") ? actor : (await api("com.atproto.identity.resolveHandle", { handle: actor }, signal)).did;
  const { thread } = await api("app.bsky.feed.getPostThread", { uri: `at://${did}/app.bsky.feed.post/${rkey}`, depth: "6", parentHeight: "10" }, signal);
  if (thread?.$type !== "app.bsky.feed.defs#threadViewPost") throw new Error(`Bluesky post unavailable: ${thread?.$type}`);
  const ancestors: Raw[] = [];
  for (let t = thread.parent; t?.post; t = t.parent) ancestors.unshift(t.post);
  const below: Raw[] = [];
  for (let t = thread; (t = t.replies?.find((r: Raw) => r.post?.author.did === did)); ) below.push(t.post);
  const attachments: Attachment[] = [];
  const { id, url, createdAt, ...focal } = post(thread.post, attachments);
  const parts = (views: Raw[]) => views.map((v) => post(v, attachments));
  const self = ancestors.every((a) => a.author.did === did);
  const meta: Meta = { ...focal, replyingTo: thread.parent?.post?.author.handle,
    parents: self ? undefined : parts(ancestors), thread: parts(self ? [...ancestors, ...below] : below), threadIndex: self ? ancestors.length : 0 };
  const chain = new Set(below);
  function collectReplies(node: Raw) {
    for (const child of node.replies ?? []) {
      if (!child.post) continue;
      if (!chain.has(child.post)) (meta.replies ??= []).push({ ...post(child.post, attachments), parent: node.post.uri });
      collectReplies(child);
    }
  }
  collectReplies(thread);
  const related = [...meta.parents ?? [], ...meta.thread ?? [], ...meta.replies ?? []].flatMap((p) => [p, ...(p.quoted ? [p.quoted] : [])]);
  return { externalId: id, url, createdAt, author: `${focal.author.name} (@${focal.author.handle})`, attachments, meta,
    text: [focal.text, ...[focal.quoted, ...related].filter((p) => p !== undefined).map(attributed)].filter(Boolean).join("\n\n") };
}

/** The post as the link's page describes it, when the API cannot be read. */
function fallback(actor: string, rkey: string, page: LinkMeta): Item {
  const meta: Meta = { author: { name: page.author ?? page.title, handle: actor, verified: false }, text: page.description ?? "", entities: [], media: [], counts: {} };
  return { externalId: `at://${actor}/app.bsky.feed.post/${rkey}`, url: `https://bsky.app/profile/${actor}/post/${rkey}`,
    author: page.author ?? page.title, createdAt: page.publishedAt, text: meta.text, meta };
}

const ICONS = {
  replies: ["M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"],
  reposts: ["m2 9 3-3 3 3", "M13 18H7a2 2 0 0 1-2-2V6", "m22 15-3 3-3-3", "M11 6h6a2 2 0 0 1 2 2v10"],
  likes: ["M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5"],
  quotes: ["M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z", "M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"],
  verified: ["M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z", "m16 9-5.5 5.5L8 12"],
  thread: ["M12 3v6", "M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0", "M12 15v6"],
  reply: ["M20 18v-2a4 4 0 0 0-4-4H4", "m9 17-5-5 5-5"],
  play: ["M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"],
};
const METRICS = [["replies", "Replies"], ["reposts", "Reposts"], ["likes", "Likes"], ["quotes", "Quotes"]] as const;
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat();
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const moment = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

const icon = (name: keyof typeof ICONS, label?: string) =>
  html`<svg class="icon" viewBox="0 0 24 24" ${label ? html`role="img" aria-label="${label}"` : html`aria-hidden="true"`}>${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;

function text(p: Post) {
  if (!p.text.trim()) return;
  const parts: (string | Html)[] = [];
  let at = 0;
  for (const e of p.entities) {
    if (e.start < at || e.end > p.text.length) continue;
    const href = web(e.url);
    const label = p.text.slice(e.start, e.end);
    parts.push(p.text.slice(at, e.start), href ? html`<a href="${href}">${label}</a>` : label);
    at = e.end;
  }
  parts.push(p.text.slice(at));
  return html`<p class="text" dir="auto" lang="${p.language}">${parts}</p>`;
}

const avatar = (a: Author) => a.avatar ? html`<img class="avatar" src="${a.avatar}" alt="" width="36" height="36" loading="lazy" />` : html`<span class="avatar"></span>`;

function header(p: Post, view: View, quoted: boolean, thread?: number) {
  const time = p.createdAt && (quoted || view === "card") && html`<time datetime="${p.createdAt}">${day.format(new Date(p.createdAt))}</time>`;
  return html`<header class="bsky-head">${avatar(p.author)}<span class="bsky-who">
    <span class="bsky-name"><b>${p.author.name}</b>${p.author.verified && icon("verified", "Verified")}</span>
    <span class="meta">@${p.author.handle}</span>
    ${thread && html`<span class="meta bsky-cue">${icon("thread", "Thread")}${thread}</span>`}
    ${time && html`<a class="meta bsky-time" href="${p.url}">${time}</a>`}
  </span></header>`;
}

function media(p: Post, b: Bookmark, view: View) {
  if (!p.media.length) return;
  const cell = (m: Media) => {
    const image = b.attachments[m.attachment];
    const [width, height] = m.width && m.height ? [m.width, m.height] : [16, 9];
    const src = image?.type === "image" ? mediaSrc(image) : web(m.poster);
    const img = src && html`<img src="${src}" alt="${m.alt ?? ""}" width="${width}" height="${height}" loading="lazy" />`;
    if (m.type === "photo") return html`<a class="bsky-m" href="${image?.url}">${img}</a>`;
    const video = m.videoAttachment === undefined ? undefined : b.attachments[m.videoAttachment];
    if (view === "detail" && video?.path)
      return html`<video src="${mediaSrc(video)}" poster="${src}" width="${width}" height="${height}" controls preload="none" aria-label="${m.alt ?? "Video"}"></video>`;
    const poster = html`${img}<span class="bsky-play">${icon("play", "Video")}</span>`;
    return view === "detail" && video?.type === "video"
      ? html`<div class="bsky-m bsky-video" data-play="${m.videoAttachment}">${poster}</div>`
      : html`<a class="bsky-m bsky-video" data-play="" href="${p.url}">${poster}</a>`;
  };
  return html`<div class="media bsky-n${p.media.length}">${p.media.map(cell)}</div>`;
}

function preview(card: NonNullable<Post["card"]>, view: View) {
  const href = web(card.url);
  if (!href || !(card.title || card.image)) return;
  return html`<a class="bsky-card" href="${href}">
    ${web(card.image) && html`<img src="${card.image}" alt="" width="1200" height="628" loading="lazy" />`}
    <span class="bsky-card-text">
      <span class="meta">${new URL(href).hostname.replace(/^www\./, "")}</span>
      ${card.title && html`<span>${card.title}</span>`}
      ${view === "detail" && card.description && html`<span class="meta">${card.description}</span>`}
    </span>
  </a>`;
}

const content = (p: Post, b: Bookmark, view: View) => html`${text(p)}${media(p, b, view)}${p.card && preview(p.card, view)}
  ${p.quoted && html`<div class="quote">${header(p.quoted, view, true)}${text(p.quoted)}${media(p.quoted, b, view)}${p.quoted.card && preview(p.quoted.card, view)}</div>`}`;

const metrics = (p: Post) => html`<footer class="metrics">${METRICS.map(([key, label]) => {
  const n = p.counts[key];
  return n != null && html`<span title="${full.format(n)} ${label}">${icon(key, label)}<b>${n ? compact.format(n) : ""}</b></span>`;
})}</footer>`;

export default {
  id: "bluesky",
  name: "Bluesky",
  site: "https://bsky.app",
  async fromUrl(url, page) {
    const match = ["bsky.app", "www.bsky.app"].includes(url.hostname) && url.pathname.match(POST_PATH);
    if (!match) return;
    const [, actor, rkey] = match as unknown as [string, string, string];
    try {
      return await read(decodeURIComponent(actor), rkey);
    } catch (e) {
      console.warn(`Bluesky read ${url} from its page: ${e}`);
      return fallback(decodeURIComponent(actor), rkey, page);
    }
  },
  // Card: avatar gutter + content column. Detail: header row, content full width; parents and thread joined by a line.
  css: `
.bsky-post, .bsky-parent, .bsky-reply { display: grid; grid-template-columns: 36px minmax(0, 1fr); column-gap: 12px; }
.bsky-head { display: contents; }
.bsky-head > .avatar { grid-column: 1; grid-row: span 2; }
.bsky-who, .bsky-body { grid-column: 2; }
.bsky-who { display: flex; flex: 1; align-items: baseline; gap: 6px; min-width: 0; white-space: nowrap; }
.bsky-who > * { overflow: hidden; text-overflow: ellipsis; }
.bsky-name { display: inline-flex; align-items: center; gap: 3px; min-width: 0; }
.bsky-name b { overflow: hidden; text-overflow: ellipsis; font-weight: 600; }
.plugin-body .bsky-name .icon { color: var(--brand); }
.plugin-body a.bsky-time { flex: none; margin-left: auto; color: inherit; }
.bsky-who > .bsky-cue { display: inline-flex; flex: none; align-self: center; align-items: center; gap: 2px; font-variant-numeric: tabular-nums; }
.plugin-body .bsky-cue .icon { width: 14px; height: 14px; }
.bsky-context { grid-column: 1 / -1; display: flex; align-items: center; gap: 6px; margin-bottom: 4px; color: var(--muted-foreground); font-size: 13px; }
.plugin-body .bsky-context .icon { width: 14px; height: 14px; }
.bsky-body { margin-top: 2px; min-width: 0; }
.bsky-body > * + *, .bsky-thread > li > * + * { margin-top: 12px; }
.plugin-body[data-view="card"] .bsky-body .text { -webkit-line-clamp: 3; }
.plugin-body[data-view="card"] .bsky-body > :first-child:not(.text) { margin-top: 10px; }
.bsky-body > time, .bsky-thread > li > time { display: block; }
.plugin-body[data-view="detail"] > .bsky-post { display: block; }
.plugin-body[data-view="detail"] > .bsky-post > .bsky-head { display: flex; align-items: center; gap: 12px; }
.plugin-body[data-view="detail"] > .bsky-post > .bsky-head .avatar, .plugin-body .bsky-parent > .bsky-head > .avatar { width: 40px; height: 40px; }
.plugin-body[data-view="detail"] > .bsky-post > .bsky-head .bsky-who { flex-direction: column; align-items: flex-start; gap: 0; }
.plugin-body[data-view="detail"] > .bsky-post > .bsky-body { margin-top: 12px; }
.plugin-body .bsky-parent + * { margin-top: 0; }
.bsky-parent { position: relative; grid-template-columns: 40px minmax(0, 1fr); padding-bottom: 16px; }
.plugin-body .bsky-thread { margin-top: 12px; padding: 0; list-style: none; }
.bsky-thread > li { position: relative; padding-left: 52px; }
.bsky-thread > li + li { margin-top: 16px; }
.bsky-parent::before, .bsky-thread > li:not(:last-child)::before { content: ""; position: absolute; left: 19px; width: 2px; border-radius: 1px; background: color-mix(in srgb, var(--muted-foreground) 35%, transparent); }
.bsky-parent::before { top: 44px; bottom: 4px; }
.bsky-thread > li:not(:last-child)::before { top: 0; bottom: -12px; }
.plugin-body .quote { overflow: hidden; }
.plugin-body .quote .bsky-head { display: flex; align-items: center; gap: 6px; }
.plugin-body .quote .bsky-head .avatar { width: 20px; height: 20px; }
.quote > * + * { margin-top: 8px; }
.bsky-n2, .bsky-n3, .bsky-n4 { aspect-ratio: 16 / 9; grid-template-rows: minmax(0, 1fr); }
.bsky-n3, .bsky-n4 { grid-template-rows: repeat(2, minmax(0, 1fr)); }
.bsky-n3 > :first-child { grid-row: span 2; }
.plugin-body .bsky-m { position: relative; display: block; min-height: 0; }
.bsky-video:not(:has(img)) { aspect-ratio: 16 / 9; }
.plugin-body .bsky-replies { margin-top: 24px; padding-top: 16px; border-top: 1px solid var(--border); }
.plugin-body .bsky-replies ol { margin-top: 16px; padding: 0; list-style: none; }
.plugin-body .bsky-replies ol ol { padding-inline-start: 16px; border-inline-start: 2px solid var(--border); }
.bsky-replies li + li { margin-top: 20px; }
.bsky-play { position: absolute; top: 50%; left: 50%; display: grid; place-items: center; width: 40px; height: 40px; margin: -20px 0 0 -20px; border-radius: 9999px; color: var(--color-white, #fff); background: color-mix(in srgb, var(--color-black, #000) 65%, transparent); }
.plugin-body .bsky-play .icon { width: 18px; height: 18px; fill: currentColor; stroke: none; }
.plugin-body a.bsky-card { display: block; overflow: hidden; border: 1px solid var(--border); border-radius: 12px; color: inherit; text-decoration: none; }
.plugin-body a.bsky-card:hover { background: var(--accent); }
.plugin-body a.bsky-card img { aspect-ratio: 1200 / 628; border-radius: 0; outline: none; border-bottom: 1px solid var(--border); }
.bsky-card-text { display: grid; gap: 2px; padding: 12px; font-size: 14px; line-height: 1.4; }
.bsky-card-text > :nth-child(2) { font-weight: 500; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const p: Post = { ...m, id: b.externalId, url: b.url, createdAt: b.createdAt ?? "" };
    const detail = view === "detail";
    const at = Math.min(Math.max(m.threadIndex ?? 0, 0), m.thread?.length ?? 0);
    const thread = detail && m.thread?.length ? [...m.thread.slice(0, at), p, ...m.thread.slice(at)] : undefined;
    const parents = detail ? m.parents ?? [] : [];
    const replies = detail ? m.replies ?? [] : [];
    const replyIds = new Set(replies.map((r) => r.id));
    const children = Map.groupBy(replies, (r) => replyIds.has(r.parent) ? r.parent : undefined);
    const branch = (r: Post): Html => {
      const nested = children.get(r.id);
      return html`<li><article class="bsky-reply">${header(r, "card", false)}
        <div class="bsky-body">${content(r, b, "detail")}${metrics(r)}</div>
      </article>${nested && html`<ol>${nested.map(branch)}</ol>`}</li>`;
    };
    const replyTo = !parents.length && m.replyingTo !== m.author.handle && m.replyingTo;
    const own = html`${detail && p.createdAt && html`<time class="meta" datetime="${p.createdAt}">${moment.format(new Date(p.createdAt))}</time>`}${metrics(p)}`;
    return html`${parents.map((q) => html`<article class="bsky-parent">${header(q, "card", false)}<div class="bsky-body">${content(q, b, view)}</div></article>`)}
    <article class="bsky-post">
      ${replyTo && html`<p class="bsky-context">${icon("reply")}<a href="https://bsky.app/profile/${replyTo}">@${replyTo}</a></p>`}
      ${header(p, view, false, !detail && m.thread?.length ? m.thread.length + 1 : undefined)}
      ${thread
        ? html`<ol class="bsky-thread">${thread.map((t) => html`<li>${content(t, b, view)}${t === p && own}</li>`)}</ol>`
        : html`<div class="bsky-body">${content(p, b, view)}${own}</div>`}
    </article>
    ${replies.length > 0 && html`<section class="bsky-replies">
      <h3>Replies</h3><ol>${children.get(undefined)?.map(branch)}</ol>
    </section>`}`;
  },
} satisfies Plugin;
