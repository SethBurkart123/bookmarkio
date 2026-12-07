import { html, mediaSrc, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

type Kind = "track" | "album" | "playlist" | "episode" | "show" | "artist";
export type Meta = { kind: Kind; artist?: string; album?: string; year?: string; owner?: string; count?: string; show?: string; listeners?: string; description?: string };

type OEmbed = { title?: string; thumbnail_url?: string };

const PATH = /^\/(?:intl-[\w-]+\/)?(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]+)/;
const get = (url: string, method = "GET") => fetchPublic(url, { method, headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8_000) });

/** The page's og:description, e.g. "Rick Astley · Whenever You Need Somebody · Song · 1987", as fields. */
function facts(kind: Kind, d = ""): Omit<Meta, "kind"> {
  const p = d.split(" · ");
  const year = p.find((s) => /^\d{4}$/.test(s));
  const count = p.find((s) => /^\d[\d,]* (songs?|items?|episodes?)$/.test(s));
  const song = p.indexOf("Song");
  switch (kind) {
    case "track": return song > 0 ? { artist: p[0], album: song > 1 ? p[1] : undefined, year } : {};
    case "album": return p.length > 2 ? { artist: p[0], year, count } : {};
    case "playlist": return p[0] === "Playlist" ? { owner: p[1], count } : { description: d || undefined };
    case "episode": return { show: d.match(/^Listen to this episode from (.+?) on Spotify\./)?.[1] };
    case "artist": return { listeners: d.match(/([\d.,]+\w?) monthly listeners/)?.[1] };
    case "show": return { description: d || undefined };
  }
}

const ENTITIES: Record<string, string> = { amp: "&", quot: '"', "#x27": "'", "#39": "'", lt: "<", gt: ">" };
const described = (page: string) => page.match(/<meta property="og:description" content="([^"]*)"/)?.[1]?.replace(/&(amp|quot|#x27|#39|lt|gt);/g, (_, e: string) => ENTITIES[e]!);

const line = (m: Meta) =>
  ({ track: [m.artist, m.album], album: [m.artist, m.year], playlist: [m.owner, m.count], episode: [m.show], show: [], artist: [m.listeners && `${m.listeners} monthly listeners`] })[m.kind].filter(Boolean);

const MIC = ["M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z", "M19 10v2a7 7 0 0 1-14 0v-2", "M12 19v3"];
const ICONS: Record<Kind | "open", string[]> = {
  track: ["M9 18V5l12-2v13", "M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M18 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"],
  album: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"],
  playlist: ["M21 15V6", "M18.5 18a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z", "M12 12H3", "M16 6H3", "M12 18H3"],
  episode: MIC,
  show: MIC,
  artist: ["M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2", "M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z"],
  open: ["M15 3h6v6", "M10 14 21 3", "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"],
};
const icon = (name: Kind | "open", label?: string) =>
  html`<svg class="icon" viewBox="0 0 24 24" ${label ? html`role="img" aria-label="${label}"` : html`aria-hidden="true"`}>${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;

/** A Spotify track, album, playlist, episode, show or artist from its public oEmbed and page metadata. Nothing to sign in to or sync. */
export default {
  id: "spotify",
  name: "Spotify",
  site: "https://open.spotify.com",
  async fromUrl(url, page) {
    const short = url.hostname === "spotify.link";
    if (!short && !(url.hostname === "open.spotify.com" && PATH.test(url.pathname))) return;
    const target = short ? await get(url.href, "HEAD").then((r) => new URL(r.url), () => undefined) : url;
    const [, kind, id] = (target?.hostname === "open.spotify.com" && target.pathname.match(PATH)) || [];
    if (!id) return; // a short link that did not resolve stays a plain link
    const href = `https://open.spotify.com/${kind}/${id}`;
    // The page serves og:description only to non-browser agents, so it is read here rather than taken from `page`.
    const [o, description = page.description] = await Promise.all([
      get(`https://open.spotify.com/oembed?url=${encodeURIComponent(href)}`).then((r) => r.json() as Promise<OEmbed>).catch(() => ({}) as OEmbed),
      get(href).then((r) => r.text()).then(described, () => undefined),
    ]);
    const meta: Meta = { kind: kind as Kind, ...facts(kind as Kind, description) };
    const cover = o.thumbnail_url ?? page.image;
    return {
      externalId: `${kind}:${id}`,
      url: href,
      title: o.title ?? page.title,
      text: description ?? "",
      author: meta.artist ?? meta.owner ?? meta.show,
      createdAt: page.publishedAt,
      attachments: cover ? [{ type: "image", url: cover }] : [],
      meta,
    };
  },
  css: `
.spotify { display: flex; gap: 12px; align-items: flex-start; min-width: 0; }
.spotify-cover { width: 64px; height: 64px; flex: none; overflow: hidden; border-radius: 6px; background: var(--muted); }
.plugin-body[data-view="detail"] .spotify { gap: 16px; }
.plugin-body[data-view="detail"] .spotify-cover { width: 160px; height: 160px; border-radius: 8px; }
.spotify-artist .spotify-cover { border-radius: 9999px; }
.plugin-body .spotify-cover img { height: 100%; border-radius: inherit; }
.spotify-body { flex: 1; min-width: 0; }
.spotify-body > * + * { margin-top: 4px; }
.plugin-body .spotify-title { display: flex; align-items: center; gap: 6px; font-size: 15px; font-weight: 500; }
.spotify-title > span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.plugin-body[data-view="detail"] .spotify-title { font-size: 18px; font-weight: 600; }
.plugin-body[data-view="detail"] .spotify-title > span { white-space: normal; }
.spotify-title > .icon { color: var(--muted-foreground); }
.spotify-line { display: flex; flex-wrap: wrap; gap: 0 12px; min-width: 0; }
.plugin-body[data-view="card"] .spotify-line { flex-wrap: nowrap; }
.plugin-body[data-view="card"] .spotify-line > span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.plugin-body .spotify-open { display: inline-flex; align-items: center; gap: 6px; font-size: 14px; }
.plugin-body[data-view="detail"] .spotify-body > * + * { margin-top: 8px; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const cover = b.attachments.find((a) => a.type === "image");
    const facts = line(m);
    return html`<article class="spotify spotify-${m.kind}">
      <div class="spotify-cover">${cover && html`<img src="${mediaSrc(cover)}" alt="" width="300" height="300" loading="lazy" />`}</div>
      <div class="spotify-body">
        <h3 class="spotify-title">${icon(m.kind, m.kind)}<span dir="auto">${b.title}</span></h3>
        ${facts.length > 0 && html`<p class="meta spotify-line">${facts.map((s) => html`<span dir="auto">${s}</span>`)}</p>`}
        ${view === "detail" && m.description && html`<p class="text" dir="auto">${m.description}</p>`}
        <a class="spotify-open" href="${b.url}">${icon("open")}Spotify</a>
      </div>
    </article>`;
  },
} satisfies Plugin;
