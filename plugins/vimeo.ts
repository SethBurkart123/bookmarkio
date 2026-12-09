import { html, mediaSrc, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

export type Meta = { authorUrl?: string; duration?: number };

type OEmbed = { title?: string; author_name?: string; author_url?: string; description?: string; thumbnail_url?: string; duration?: number; upload_date?: string };

const PAGE = /^\/(?:channels\/[\w-]+\/)?(\d+)(?:\/([\da-f]+))?\/?$/;
const PLAYER = /^\/video\/(\d+)\/?$/;
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const pad = (n: number) => String(n).padStart(2, "0");
const clock = (s: number) => `${s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}` : Math.floor(s / 60)}:${pad(s % 60)}`;
const play = html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3l14 9-14 9z" /></svg>`;

/** A Vimeo video from its public oEmbed: title, creator, poster, duration and upload date. Nothing to sign in to or sync. */
export default {
  id: "vimeo",
  name: "Vimeo",
  site: "https://vimeo.com",
  async fromUrl(url, page) {
    const host = url.hostname.replace(/^www\./, "");
    const match = host === "vimeo.com" ? url.pathname.match(PAGE) : host === "player.vimeo.com" ? url.pathname.match(PLAYER) : null;
    if (!match) return;
    const id = match[1]!;
    // An unlisted video is reachable only with its hash; the player carries it as ?h=.
    const hash = match[2] ?? url.searchParams.get("h")?.match(/^[\da-f]+$/)?.[0];
    const href = `https://vimeo.com/${id}${hash ? `/${hash}` : ""}`;
    const o = await fetchPublic(`https://vimeo.com/api/oembed.json?width=1280&url=${encodeURIComponent(href)}`, { headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8_000) })
      .then((r) => r.json() as Promise<OEmbed>)
      .catch(() => ({}) as OEmbed);
    const poster = o.thumbnail_url ?? page.image;
    return {
      externalId: id,
      url: href,
      title: o.title ?? page.title,
      text: o.description ?? page.description ?? "",
      author: o.author_name ?? page.author,
      // shortcut: upload_date has no zone and is read as UTC; Vimeo's may be US Eastern, so the time can be off by hours.
      createdAt: o.upload_date ? new Date(`${o.upload_date.replace(" ", "T")}Z`).toISOString() : page.publishedAt,
      attachments: [...poster ? [{ type: "image" as const, url: poster }] : [], { type: "video", url: href }],
      meta: { authorUrl: o.author_url, duration: o.duration } satisfies Meta,
    };
  },
  // Card: poster beside the text, stacked once the text would get narrower than 55%. Detail: everything at full width.
  css: `
.vimeo { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px 12px; }
.vimeo > .vimeo-poster { flex: 1 1 168px; }
.vimeo-info { flex: 999 1 0; min-width: 55%; }
.vimeo-info > .meta { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.plugin-body[data-view="detail"] .vimeo { display: block; }
.plugin-body[data-view="detail"] .vimeo > * + * { margin-top: 12px; }
.vimeo-poster { position: relative; display: block; aspect-ratio: 16 / 9; overflow: hidden; border-radius: 12px; background: var(--muted); }
video.vimeo-poster { width: 100%; height: auto; }
.plugin-body .vimeo-poster img { position: absolute; inset: 0; height: 100%; }
.vimeo-play, .vimeo-time { position: absolute; color: #fff; background: rgb(0 0 0 / 0.65); }
.vimeo-play { inset: 0; display: grid; place-items: center; width: 40px; height: 40px; margin: auto; border-radius: 9999px; }
.plugin-body[data-view="detail"] .vimeo-play { width: 56px; height: 56px; }
.plugin-body .vimeo-play .icon { fill: currentColor; stroke: none; }
.vimeo-time { right: 6px; bottom: 6px; padding: 0 4px; border-radius: 4px; font-size: 12px; font-weight: 500; line-height: 18px; font-variant-numeric: tabular-nums; }
.plugin-body .vimeo-title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; font-size: 15px; font-weight: 500; }
.plugin-body[data-view="detail"] .vimeo-title { display: block; font-size: 18px; font-weight: 600; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const poster = b.attachments.find((a) => a.type === "image");
    const detail = view === "detail";
    const index = b.attachments.findIndex((a) => a.type === "video");
    const video = b.attachments[index];
    return html`<article class="vimeo">
      ${detail && video?.path
        ? html`<video class="vimeo-poster" src="${mediaSrc(video)}" poster="${poster ? mediaSrc(poster) : undefined}" width="1280" height="720" controls preload="none"></video>`
        : html`<a class="vimeo-poster" href="${b.url}" data-play="${detail && index >= 0 ? String(index) : ""}" aria-label="Play ${b.title}">
        ${poster && html`<img src="${mediaSrc(poster)}" alt="" width="1280" height="720" loading="lazy" />`}
        <span class="vimeo-play">${play}</span>
        ${m.duration != null && html`<span class="vimeo-time">${clock(m.duration)}</span>`}
      </a>`}
      <div class="vimeo-info">
        <h3 class="vimeo-title" dir="auto">${b.title}</h3>
        ${b.author && (detail && m.authorUrl ? html`<p><a href="${m.authorUrl}">${b.author}</a></p>` : html`<p class="meta" dir="auto">${b.author}</p>`)}
        ${b.createdAt && html`<footer class="metrics"><time datetime="${b.createdAt}">${day.format(new Date(b.createdAt))}</time></footer>`}
      </div>
      ${detail && b.text && html`<p class="text" dir="auto">${b.text}</p>`}
    </article>`;
  },
} satisfies Plugin;
