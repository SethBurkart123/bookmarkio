import { html, mediaSrc, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

type Kind = "song" | "album" | "artist" | "podcast";
export type Meta = { kind: Kind; artist?: string; genre?: string; year?: string; count?: number };

type Result = { collectionName?: string; trackName?: string; artistName?: string; artworkUrl100?: string; previewUrl?: string; primaryGenreName?: string; releaseDate?: string; trackCount?: number };

const MUSIC = /^\/([a-z]{2})\/(album|artist)\/(?:[^/]+\/)?(\d+)/;
const PODCAST = /^\/([a-z]{2})\/podcast\/(?:[^/]+\/)?id(\d+)/;

function parse(url: URL): { cc: string; kind: Kind; id: string } | undefined {
  if (url.hostname === "podcasts.apple.com") {
    const [, cc, id] = url.pathname.match(PODCAST) ?? [];
    return id ? { cc: cc!, kind: "podcast", id } : undefined;
  }
  if (url.hostname !== "music.apple.com") return;
  const [, cc, type, id] = url.pathname.match(MUSIC) ?? [];
  if (!id) return;
  const song = type === "album" && url.searchParams.get("i");
  return song ? { cc: cc!, kind: "song", id: song } : { cc: cc!, kind: type as Kind, id };
}

const ICONS: Record<Kind, string[]> = {
  song: ["M9 18V5l12-2v13", "M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M18 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"],
  album: ["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"],
  artist: ["M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2", "M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z"],
  podcast: ["M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z", "M19 10v2a7 7 0 0 1-14 0v-2", "M12 19v3"],
};

/** An Apple Music song, album or artist, or an Apple Podcasts show, from the public iTunes lookup API. */
export default {
  id: "applemusic",
  name: "Apple Music & Podcasts",
  site: "https://music.apple.com",
  async fromUrl(url, page) {
    const link = parse(url);
    if (!link) return;
    const { cc, kind, id } = link;
    const r = await fetchPublic(`https://itunes.apple.com/lookup?id=${id}&country=${cc}`, { headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8_000) })
      .then((res) => res.json() as Promise<{ results?: Result[] }>)
      .then((j) => j.results?.[0], () => undefined);
    const meta: Meta = { kind, artist: kind === "artist" ? undefined : r?.artistName, genre: r?.primaryGenreName, year: r?.releaseDate?.slice(0, 4), count: kind === "album" ? r?.trackCount : undefined };
    const cover = r?.artworkUrl100?.replace(/100x100/, "600x600") ?? page.image;
    const preview = kind === "song" ? r?.previewUrl : undefined;
    return {
      externalId: `${kind}:${id}`,
      url: kind === "podcast" ? `https://podcasts.apple.com/${cc}/podcast/id${id}` : kind === "song" ? `https://music.apple.com/${cc}/song/${id}` : `https://music.apple.com/${cc}/${kind}/${id}`,
      title: (kind === "song" ? r?.trackName : kind === "artist" ? r?.artistName : r?.collectionName) ?? page.title,
      text: page.description ?? "",
      author: meta.artist,
      createdAt: r?.releaseDate ?? page.publishedAt,
      attachments: [...cover ? [{ type: "image" as const, url: cover }] : [], ...preview ? [{ type: "other" as const, url: preview }] : []],
      meta,
    };
  },
  css: `
.applemusic { display: flex; gap: 12px; align-items: flex-start; min-width: 0; }
.applemusic-cover { width: 64px; height: 64px; flex: none; overflow: hidden; border-radius: 6px; background: var(--muted); }
.plugin-body[data-view="detail"] .applemusic-cover { width: 160px; height: 160px; border-radius: 8px; }
.applemusic-artist .applemusic-cover { border-radius: 9999px; }
.plugin-body .applemusic-cover img { height: 100%; border-radius: inherit; }
.applemusic-body { flex: 1; min-width: 0; }
.applemusic-body > * + * { margin-top: 4px; }
.plugin-body .applemusic-title { display: flex; align-items: center; gap: 6px; font-size: 15px; font-weight: 500; }
.applemusic-title > span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.plugin-body[data-view="detail"] .applemusic-title { font-size: 18px; font-weight: 600; }
.plugin-body[data-view="detail"] .applemusic-title > span { white-space: normal; }
.applemusic-title > .icon { color: var(--muted-foreground); }
.applemusic-line { display: flex; flex-wrap: wrap; gap: 0 12px; min-width: 0; font-variant-numeric: tabular-nums; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const cover = b.attachments.find((a) => a.type === "image");
    const preview = view === "detail" && b.attachments.find((a) => a.type === "other");
    const facts = [m.artist, m.genre, m.year, m.count && `${m.count} tracks`].filter(Boolean);
    return html`<article class="applemusic applemusic-${m.kind}">
      <div class="applemusic-cover">${cover && html`<img src="${mediaSrc(cover)}" alt="" width="300" height="300" loading="lazy" />`}</div>
      <div class="applemusic-body">
        <h3 class="applemusic-title"><svg class="icon" viewBox="0 0 24 24" role="img" aria-label="${m.kind}">${ICONS[m.kind].map((d) => html`<path d="${d}" />`)}</svg><span dir="auto">${b.title}</span></h3>
        ${facts.length > 0 && html`<p class="meta applemusic-line">${facts.map((s) => html`<span dir="auto">${s}</span>`)}</p>`}
        ${preview && html`<audio src="${mediaSrc(preview)}" controls preload="none" aria-label="Song preview"></audio>`}
      </div>
    </article>`;
  },
} satisfies Plugin;
