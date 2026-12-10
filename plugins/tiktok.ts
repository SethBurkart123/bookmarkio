import { parseHTML } from "linkedom";
import { html, mediaSrc, type Item, type LinkMeta, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";
import { verified, verifiedCss } from "./shared/verified";

export type Meta = { kind: "video" | "photo"; name?: string; handle?: string; authorAvatar?: string; authorVerified?: boolean };

type OEmbed = { title?: string; author_name?: string; author_unique_id?: string; thumbnail_url?: string };
type Hydration = { __DEFAULT_SCOPE__?: { "webapp.video-detail"?: { itemInfo?: { itemStruct?: {
  id?: string; author?: { nickname?: string; uniqueId?: string; avatarThumb?: string; verified?: boolean };
} } } } };

const POST = /^\/@([\w.-]+)\/(video|photo)\/(\d+)/;
const TAG = /(#[\p{L}\p{N}_]+)/u;
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const get = (url: string, method = "GET") => fetchPublic(url, { method, headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8_000) });

async function readAuthor(href: string, id: string) {
  const response = await get(href);
  if (!response.ok) return;
  const { document } = parseHTML(await response.text());
  const source = document.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__")?.textContent;
  if (!source) return;
  const data: Hydration = JSON.parse(source);
  const post = data.__DEFAULT_SCOPE__?.["webapp.video-detail"]?.itemInfo?.itemStruct;
  if (post?.id === id) return post.author;
}

const fromPage = (page: LinkMeta): Item => ({
  externalId: page.url,
  url: page.url,
  title: page.title,
  text: page.description ?? "",
  attachments: page.image ? [{ type: "image", url: page.image }] : [],
  meta: { kind: "video" } satisfies Meta,
});

const caption = (text: string) =>
  text.split(TAG).map((s, i) => (i % 2 ? html`<a class="tiktok-tag" href="https://www.tiktok.com/tag/${encodeURIComponent(s.slice(1))}">${s}</a>` : s));

/** A TikTok video or photo post from its public oEmbed: caption, author and poster. Nothing to sign in to or sync. */
export default {
  id: "tiktok",
  name: "TikTok",
  site: "https://www.tiktok.com",
  async fromUrl(url, page) {
    const host = url.hostname.replace(/^(www|m)\./, "");
    const short = host === "vm.tiktok.com" || host === "vt.tiktok.com" || (host === "tiktok.com" && /^\/t\/\w+/.test(url.pathname));
    if (!short && !(host === "tiktok.com" && POST.test(url.pathname))) return;
    const target = short ? await get(url.href, "HEAD").then((r) => new URL(r.url), () => undefined) : url;
    const [, user, kind, id] = target?.pathname.match(POST) ?? [];
    if (!id) return fromPage(page);
    const href = `https://www.tiktok.com/@${user}/${kind}/${id}`;
    const [o, author] = await Promise.all([
      get(`https://www.tiktok.com/oembed?url=${encodeURIComponent(href)}`).then((r) => r.json() as Promise<OEmbed>).catch(() => ({}) as OEmbed),
      readAuthor(href, id).catch(() => undefined),
    ]);
    const name = author?.nickname || o.author_name;
    const poster = o.thumbnail_url ?? page.image;
    return {
      externalId: id,
      url: href,
      text: o.title ?? page.description ?? "",
      author: name || user,
      createdAt: new Date(Number(BigInt(id) >> 32n) * 1000).toISOString(), // the id's top 32 bits are its Unix time
      attachments: [...poster ? [{ type: "image" as const, url: poster }] : [], ...kind === "video" ? [{ type: "video" as const, url: href }] : []],
      meta: { kind: kind as Meta["kind"], name, handle: author?.uniqueId || o.author_unique_id || user,
        ...author?.avatarThumb && /^https:\/\//i.test(author.avatarThumb) && { authorAvatar: author.avatarThumb },
        ...typeof author?.verified === "boolean" && { authorVerified: author.verified } } satisfies Meta,
    };
  },
  css: `${verifiedCss}
.tiktok > * + * { margin-top: 8px; }
.tiktok-author { display: flex; align-items: center; gap: 6px; min-width: 0; }
.tiktok-author > .avatar { margin-right: 4px; }
.tiktok-name { display: inline-flex; align-items: center; gap: 3px; min-width: 0; }
.tiktok-author > *, .tiktok-name > b { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.tiktok-author > .meta { flex: 1; }
.plugin-body[data-view="card"] .tiktok-caption { -webkit-line-clamp: 3; }
.plugin-body .tiktok-tag { color: var(--muted-foreground); }
.tiktok-poster { position: relative; display: block; width: 180px; max-width: 100%; aspect-ratio: 9 / 16; overflow: hidden; border-radius: 12px; background: var(--muted); }
.plugin-body[data-view="detail"] .tiktok-poster { width: 320px; }
.plugin-body a.tiktok-poster img { height: 100%; max-height: none; }
.plugin-body .tiktok-poster .tiktok-play { position: absolute; inset: 0; margin: auto; width: 44px; height: 44px; padding: 12px 10px 12px 14px; border-radius: 9999px; background: rgb(0 0 0 / 0.5); color: #fff; fill: currentColor; stroke: none; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const poster = b.attachments.find((a) => a.type === "image");
    const detail = view === "detail";
    const index = b.attachments.findIndex((a) => a.type === "video");
    const video = b.attachments[index];
    return html`<article class="tiktok">
      <header class="tiktok-author">
        ${m.authorAvatar && html`<img class="avatar" src="${m.authorAvatar}" alt="" width="36" height="36" loading="lazy" />`}
        ${m.name && html`<span class="tiktok-name"><b dir="auto">${m.name}</b>${m.authorVerified && verified}</span>`}${m.handle && html`<span class="meta">@${m.handle}</span>`}
        ${view === "detail" && b.createdAt && html`<time class="meta" datetime="${b.createdAt}">${day.format(new Date(b.createdAt))}</time>`}
      </header>
      ${b.text && html`<p class="text tiktok-caption" dir="auto">${caption(b.text)}</p>`}
      ${detail && video?.path
        ? html`<video class="tiktok-poster" src="${mediaSrc(video)}" poster="${poster ? mediaSrc(poster) : undefined}" width="540" height="960" style="height: auto" controls preload="none"></video>`
        : (poster || video) && html`<a class="tiktok-poster" href="${b.url}" data-play="${detail && index >= 0 ? String(index) : undefined}" aria-label="${detail && index >= 0 ? "Download and play TikTok video" : "Open on TikTok"}">
        ${poster && html`<img src="${mediaSrc(poster)}" alt="" width="540" height="960" loading="lazy" />`}
        ${m.kind === "video" && html`<svg class="icon tiktok-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3l14 9-14 9z" /></svg>`}
      </a>`}
    </article>`;
  },
} satisfies Plugin;
