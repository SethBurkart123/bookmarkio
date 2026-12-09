import { parseHTML } from "linkedom";
import { html, mediaSrc, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

type Comment = { author: string; text: string; date?: string };
export type Meta = { kind: "track" | "set"; authorUrl?: string; duration?: number; plays?: number; likes?: number; comments?: number; thread?: Comment[] };

type OEmbed = { title?: string; author_name?: string; author_url?: string; description?: string; thumbnail_url?: string; html?: string };

const PATH = /^\/([\w-]+)\/(?:(sets)\/)?([\w-]+)(?:\/(s-\w+))?\/?$/;
const SITE = new Set("discover upload you search charts stream settings messages notifications pages jobs mobile stations feed pro imprint popular tags people terms-of-use creators artists signin logout connect".split(" "));
const TABS = new Set("tracks albums sets reposts likes followers following popular-tracks comments spotlight".split(" "));
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const plain = (s: string) =>
  s.replace(/<[^>]*>/g, "").replace(/&(#x?)?(\w+);/g, (m, num: string | undefined, v: string) => (num ? String.fromCodePoint(parseInt(v, num === "#x" ? 16 : 10)) : ENTITIES[v] ?? m)).trim();
const get = (url: string) => fetchPublic(url, { headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8_000) });

/** What the track page states in its tags: counts, ISO duration and the first <time pubdate> (the track's; later ones are comments'). */
function facts(page = "") {
  const count = (name: string) => Number(page.match(new RegExp(`"soundcloud:${name}" content="(\\d+)"`))?.[1] ?? NaN) || undefined;
  const [, h, m, s] = page.match(/itemprop="duration" content="PT(\d+)H(\d+)M(\d+)S"/)?.map(Number) ?? [];
  const { document } = parseHTML(page);
  const thread: Comment[] = [];
  for (const heading of document.querySelectorAll("section.comments > h2")) {
    const author = heading.querySelector("a")?.textContent?.trim();
    const body = heading.nextElementSibling;
    const text = body?.localName === "p" ? body.textContent?.trim() : undefined;
    const date = body?.nextElementSibling;
    if (author && text) thread.push({ author, text, date: date?.localName === "time" ? date.textContent?.trim() : undefined });
  }
  return {
    meta: { thread: thread.length ? thread : undefined, duration: s != null ? h! * 3600 + m! * 60 + s : undefined, plays: count("play_count"), likes: count("like_count"), comments: count("comments_count") },
    createdAt: page.match(/<time pubdate>([^<]+)<\/time>/)?.[1],
  };
}

const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const compact = new Intl.NumberFormat(undefined, { notation: "compact" });
const full = new Intl.NumberFormat();
const pad = (n: number) => String(n).padStart(2, "0");
const clock = (s: number) => `${s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}` : Math.floor(s / 60)}:${pad(s % 60)}`;
const COUNTS = [["plays", "Plays"], ["likes", "Likes"], ["comments", "Comments"]] as const;
const ICONS = {
  plays: ["M6 3l14 9-14 9z"],
  likes: ["M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"],
  comments: ["M7.9 20A9 9 0 1 0 4 16.1L2 22Z"],
  set: ["M21 15V6", "M18.5 18a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z", "M12 12H3", "M16 6H3", "M12 18H3"],
};
const icon = (name: keyof typeof ICONS, label?: string) =>
  html`<svg class="icon" viewBox="0 0 24 24" ${label ? html`role="img" aria-label="${label}"` : html`aria-hidden="true"`}>${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;

/** A SoundCloud track or set from its public oEmbed and page tags: artwork, artist, duration, date and counts. Nothing to sign in to or sync. */
export default {
  id: "soundcloud",
  name: "SoundCloud",
  site: "https://soundcloud.com",
  async fromUrl(url, page) {
    const [, user, sets, slug, secret] = (url.hostname.replace(/^(www|m)\./, "") === "soundcloud.com" && url.pathname.match(PATH)) || [];
    if (!user || SITE.has(user) || (!sets && TABS.has(slug!))) return;
    const path = `${user}/${sets ? "sets/" : ""}${slug}`.toLowerCase();
    const href = `https://soundcloud.com/${path}${secret ? `/${secret}` : ""}`;
    const [o, read] = await Promise.all([
      get(`https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(href)}`).then((r) => r.json() as Promise<OEmbed>).catch(() => ({}) as OEmbed),
      get(href).then((r) => r.text()).then(facts, () => facts()),
    ]);
    if (o.html?.includes("%2Fusers%2F")) return; // a profile page under a path this does not know
    const by = o.author_name && ` by ${o.author_name}`;
    const artwork = o.thumbnail_url ?? page.image;
    return {
      externalId: path,
      url: href,
      title: by && o.title?.endsWith(by) ? o.title.slice(0, -by.length) : (o.title ?? page.title),
      text: o.description ? plain(o.description) : (page.description ?? ""),
      author: o.author_name ?? page.author,
      createdAt: read.createdAt ?? page.publishedAt,
      attachments: artwork ? [{ type: "image", url: artwork }] : [],
      meta: { kind: sets ? "set" : "track", authorUrl: o.author_url, ...read.meta } satisfies Meta,
    };
  },
  css: `
.soundcloud { display: flex; align-items: flex-start; gap: 12px; min-width: 0; }
.soundcloud-art { position: relative; display: block; flex: none; width: 96px; aspect-ratio: 1; overflow: hidden; border-radius: 8px; background: var(--muted); }
.plugin-body .soundcloud-art img { position: absolute; inset: 0; height: 100%; border-radius: inherit; }
.soundcloud-play, .soundcloud-time { position: absolute; color: #fff; background: rgb(0 0 0 / 0.65); }
.soundcloud-play { inset: 0; display: grid; place-items: center; width: 36px; height: 36px; margin: auto; border-radius: 9999px; }
.plugin-body .soundcloud-play .icon { fill: currentColor; stroke: none; }
.soundcloud-time { right: 4px; bottom: 4px; padding: 0 4px; border-radius: 4px; font-size: 12px; font-weight: 500; line-height: 18px; font-variant-numeric: tabular-nums; }
.soundcloud-info { flex: 1; min-width: 0; }
.soundcloud-info > .meta { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.plugin-body .soundcloud-title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; font-size: 15px; font-weight: 500; }
.plugin-body .soundcloud-title .icon { display: inline; margin-inline-end: 6px; vertical-align: -2px; color: var(--muted-foreground); }
.plugin-body[data-view="detail"] .soundcloud { flex-wrap: wrap; gap: 16px; }
.plugin-body[data-view="detail"] .soundcloud-art { width: 240px; max-width: 100%; }
.plugin-body[data-view="detail"] .soundcloud-play { width: 56px; height: 56px; }
.plugin-body[data-view="detail"] .soundcloud-info > * + * { margin-top: 8px; }
.plugin-body[data-view="detail"] .soundcloud-title { display: block; font-size: 18px; font-weight: 600; }
.plugin-body[data-view="detail"] .soundcloud > .text { flex-basis: 100%; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const art = b.attachments.find((a) => a.type === "image");
    const detail = view === "detail";
    const n = detail ? full : compact;
    const counts = COUNTS.map(([k, label]) => [k, label, m[k]] as const).filter(([, , v]) => v != null);
    const metrics = (counts.length > 0 || b.createdAt) && html`<footer class="metrics">
      ${counts.map(([k, label, v]) => html`<span>${icon(k, label)}<b>${n.format(v!)}</b></span>`)}
      ${b.createdAt && html`<time datetime="${b.createdAt}">${day.format(new Date(b.createdAt))}</time>`}
    </footer>`;
    return html`<article class="soundcloud">
      <a class="soundcloud-art" href="${b.url}" data-play="" aria-label="Play ${b.title} on SoundCloud">
        ${art && html`<img src="${mediaSrc(art)}" alt="" width="500" height="500" loading="lazy" />`}
        <span class="soundcloud-play">${icon("plays")}</span>
        ${m.duration != null && html`<span class="soundcloud-time">${clock(m.duration)}</span>`}
      </a>
      <div class="soundcloud-info">
        <h3 class="soundcloud-title" dir="auto">${m.kind === "set" && icon("set", "Set")}${b.title}</h3>
        ${b.author && (detail && m.authorUrl ? html`<p><a href="${m.authorUrl}">${b.author}</a></p>` : html`<p class="meta" dir="auto">${b.author}</p>`)}
        ${metrics}
      </div>
      ${detail && b.text && html`<p class="text" dir="auto">${b.text}</p>`}
      ${detail && !!m.thread?.length && html`<section class="text"><h4>Comments</h4>
        ${m.thread.map((comment) => html`<article>
          <p class="meta"><b dir="auto">${comment.author}</b> ${comment.date && html`<time datetime="${comment.date}">${comment.date.slice(0, 10)}</time>`}</p>
          <p dir="auto">${comment.text}</p>
        </article>`)}
      </section>`}
    </article>`;
  },
} satisfies Plugin;
