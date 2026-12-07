import { html, mediaSrc, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

type Meta = { channel: string; name: string; avatar?: string; views?: string; photo?: boolean };

const POST = /^\/(?:s\/)?(\w{4,})\/(\d+)\/?$/;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) => s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e: string) =>
  e[0] === "#" ? String.fromCodePoint(e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e] ?? m);
const text = (s = "") => decode(s.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]*>/g, "")).trim();
const pick = (page: string, re: RegExp) => page.match(re)?.[1];
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

export default {
  id: "telegram",
  name: "Telegram",
  site: "https://telegram.org",
  async fromUrl(url) {
    const [, channel, id] = (url.hostname === "t.me" && url.pathname.match(POST)) || [];
    if (!channel || !id) return;
    const res = await fetchPublic(`https://t.me/${channel}/${id}?embed=1&mode=tme`, {
      headers: { "user-agent": "bookmarkest" }, signal: AbortSignal.timeout(8000),
    }).catch(() => undefined);
    const page = res?.ok ? await res.text().catch(() => "") : "";
    const body = pick(page, /class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    const name = text(pick(page, /class="tgme_widget_message_owner_name"[^>]*>([\s\S]*?)<\/a>/));
    if (!name) return;
    const photo = pick(page, /tgme_widget_message_photo_wrap[^"]*"[^>]*background-image:url\('([^']+)'\)/);
    const meta: Meta = {
      channel, name, photo: !!photo,
      avatar: pick(page, /tgme_widget_message_user_photo[^>]*>\s*<img src="([^"]+)"/),
      views: text(pick(page, /class="tgme_widget_message_views">([^<]*)</)) || undefined,
    };
    return {
      externalId: `${channel}/${id}`, url: `https://t.me/${channel}/${id}`, author: `${name} (@${channel})`,
      createdAt: pick(page, /<time[^>]*datetime="([^"]+)"/), text: text(body),
      attachments: photo ? [{ type: "image", url: photo }] : [], meta,
    };
  },
  css: `
.telegram-post > * + * { margin-top: 10px; }
.telegram-head { display: flex; align-items: center; gap: 10px; }
.plugin-body[data-view="card"] .telegram-post .text { -webkit-line-clamp: 3; }
.telegram-post .photo img { aspect-ratio: 4 / 3; object-fit: cover; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const photo = m.photo && b.attachments[0];
    return html`<article class="telegram-post">
      <header class="telegram-head">
        ${m.avatar ? html`<img class="avatar" src="${m.avatar}" alt="" width="36" height="36" loading="lazy" />` : html`<span class="avatar"></span>`}
        <b>${m.name}</b>
      </header>
      ${b.text && html`<p class="text" dir="auto">${b.text}</p>`}
      ${photo && html`<div class="photo"><img src="${mediaSrc(photo)}" alt="" width="4" height="3" loading="lazy" /></div>`}
      <footer class="metrics">${m.views && html`<span>${m.views}</span>`}${b.createdAt && html`<time datetime="${b.createdAt}">${day.format(new Date(b.createdAt))}</time>`}</footer>
    </article>`;
  },
} satisfies Plugin;
