import { defineCapture, successful, visitRecords } from "bookmarkio/capture";
import { blocks, decodeHtml, definePlugin, mediaSrc, type IconName, type MetricItem } from "bookmarkio";

type Kind = "track" | "album" | "playlist" | "episode" | "show" | "artist";
export type Meta = {
  kind: Kind;
  artist?: string;
  album?: string;
  year?: string;
  owner?: string;
  count?: string;
  show?: string;
  listeners?: string;
  description?: string;
};

type OEmbed = { title?: string; thumbnail_url?: string; thumbnail_width?: number; thumbnail_height?: number };

const PATH = /^\/(?:intl-[\w-]+\/)?(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]+)/;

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

const described = (page: string) => {
  const raw = page.match(/<meta property="og:description" content="([^"]*)"/)?.[1];
  return raw !== undefined ? decodeHtml(raw) : undefined;
};

const line = (m: Meta) =>
  (({
    track: [m.artist, m.album],
    album: [m.artist, m.year],
    playlist: [m.owner, m.count],
    episode: [m.show],
    show: [],
    artist: [m.listeners && `${m.listeners} monthly listeners`],
  })[m.kind] ?? []).filter((s): s is string => !!s);

const KIND_ICON: Record<Kind, IconName> = {
  track: "music",
  album: "music",
  playlist: "list",
  episode: "music",
  show: "music",
  artist: "users",
};

/** A Spotify track, album, playlist, episode, show or artist from its public oEmbed and page metadata. Nothing to sign in to or sync. */
export const capture = defineCapture({
  cacheSize: 12,
  matches: ["https://open.spotify.com/*"],
  feeds: [{ id: "tracks", name: "Liked Songs" }, { id: "albums", name: "Albums" }, { id: "playlists", name: "Playlists" }, { id: "list", name: "Playlist tracks", lists: true }],
  responses: [
    { id: "query", host: "^api-partner\\.spotify\\.com$", path: "^/pathfinder/v\\d+/query$", method: ["POST"], requestBody: ["operationName", "variables", "ids", "tracks", "uris"] },
    { id: "library", host: "^api\\.spotify\\.com$", path: "^/v1/(me/(tracks|albums)|playlists/[\\w]+/(followers|tracks))$", method: ["PUT", "DELETE", "POST"], requestBody: ["operationName", "variables", "ids", "tracks", "uris"] },
  ],
  setup(cap) {
    function change(uri: string, add: boolean, playlist?: string) {
      const match = /^spotify:(track|album|playlist):([a-zA-Z0-9]+)$/.exec(uri);
      if (!match) return;
      const [, kind, id] = match;
      const feed = playlist ? "list/" + playlist : kind + "s";
      const key = kind + ":" + id;
      if (add) cap.saveRef(feed, key, "https://open.spotify.com/" + kind + "/" + id);
      else cap.unsave(feed, key);
    }
    cap.onResponse("query", r => {
      const req = r.requestJson() as Record<string, any>;
      const data = (r.json() as Record<string, any>)?.data;
      if (!successful(r) || !req || !data) return;
      const { operationName: op, variables: vars } = req;
      if (data.me?.profile?.username) cap.identify({ handle: data.me.profile.username, name: data.me.profile.name });
      if (op === "addToLibrary" || op === "removeFromLibrary") {
        for (const uri of vars.uris ?? []) change(uri, op === "addToLibrary");
      } else if (op === "addToPlaylist" || op === "removeFromPlaylist") {
        const list = vars.playlistUri?.split(":").pop();
        if (list) for (const item of vars.uris ?? vars.items ?? []) change(item.uri ?? item, op === "addToPlaylist", list);
      }
      if (!/^(?:get|query|fetch|search|home|profile|album|artist|playlist|track|library)/i.test(op)) return;
      visitRecords(data, v => {
        const match = /^spotify:(track|album|playlist):([a-zA-Z0-9]+)$/.exec(v.uri);
        if (!match || !v.name) return;
        const [, kind, id] = match;
        const artist = v.artists?.items?.[0]?.profile?.name;
        const cover = (v.albumOfTrack ?? v).coverArt?.sources?.[0]?.url ?? v.images?.items?.[0]?.sources?.[0]?.url;
        const inLibrary = v.isInLibrary === true || v.saved === true ||
          (kind === "track" && /^(?:fetchLibraryTracks|getLikedTracks|libraryTracks)$/i.test(op)) ||
          (kind === "album" && /^(?:fetchLibraryAlbums|libraryAlbums)$/i.test(op));
        cap.seen({ externalId: kind + ":" + id, url: "https://open.spotify.com/" + kind + "/" + id,
          title: v.name, author: artist, text: v.name, meta: { kind, artist, album: v.albumOfTrack?.name },
          attachments: cover ? [{ type: "image", url: cover }] : [], partial: true }, false, inLibrary ? [kind + "s"] : []);
      });
    });
    cap.onResponse("library", r => {
      if (!successful(r)) return;
      const url = new URL(r.url);
      const req = r.requestJson() as Record<string, any>;
      const list = url.pathname.split("/")[3];
      const add = r.method !== "DELETE";
      if (url.pathname.endsWith("/followers")) return change("spotify:playlist:" + list, add);
      if (url.pathname.includes("/playlists/")) {
        for (const item of req?.uris ?? req?.tracks ?? []) change(item.uri ?? item, add, list);
      } else {
        const kind = url.pathname.endsWith("/albums") ? "album" : "track";
        for (const id of req?.ids ?? url.searchParams.get("ids")?.split(",") ?? []) change("spotify:" + kind + ":" + id, add);
      }
    });
  },
});

export default definePlugin<Meta>({
  id: "spotify",
  name: "Spotify",
  site: "https://open.spotify.com",
  match(url) {
    if (url.hostname === "spotify.link") return true;
    if (url.hostname !== "open.spotify.com") return;
    const [, kind, id] = url.pathname.match(PATH) ?? [];
    return id ? { externalId: `${kind}:${id}`, url: `https://open.spotify.com/${kind}/${id}` } : undefined;
  },
  async read(url, ctx) {
    const short = url.hostname === "spotify.link";
    if (!short && !(url.hostname === "open.spotify.com" && PATH.test(url.pathname))) return;
    const target = short ? await ctx.fetch(url.href, { method: "HEAD" }).then((r) => new URL(r.url), () => undefined) : url;
    const [, kind, id] = (target?.hostname === "open.spotify.com" && target.pathname.match(PATH)) || [];
    if (!id) return; // a short link that did not resolve stays a plain link
    const href = `https://open.spotify.com/${kind}/${id}`;
    // The page serves og:description only to non-browser agents, so it is read here rather than taken from `page`.
    const [o, pageDesc] = await Promise.all([
      ctx.json<OEmbed>(`https://open.spotify.com/oembed?url=${encodeURIComponent(href)}`).catch(() => ({}) as OEmbed),
      ctx.text(href).then(described, () => undefined),
    ]);
    const page = !o.title || !o.thumbnail_url || pageDesc === undefined ? await ctx.page().catch(() => undefined) : undefined;
    const description = pageDesc ?? page?.description;
    const meta: Meta = { kind: kind as Kind, ...facts(kind as Kind, description) };
    const title = o.title ?? page?.title;
    const cover = o.thumbnail_url ?? page?.image;
    const author = meta.artist ?? meta.owner ?? meta.show;
    return {
      externalId: `${kind}:${id}`,
      url: href,
      title,
      text: description ?? "",
      author,
      creator: author ? { name: author } : undefined,
      site: { name: "Spotify" },
      createdAt: page?.publishedAt,
      attachments: cover
        ? [{ type: "image", url: cover, width: o.thumbnail_width ?? 300, height: o.thumbnail_height ?? 300, alt: title }]
        : [],
      meta,
    };
  },
  render(b, view) {
    const m = b.meta;
    const cover = b.attachments.find((a) => a.type === "image");
    const factsList = line(m);
    const metrics: MetricItem[] = factsList.map((label, i) => ({
      icon: i === 0 ? KIND_ICON[m.kind] : undefined,
      label,
    }));
    return {
      layout: view === "card" && cover ? "media-aside" : undefined,
      blocks: blocks(
        cover && {
          kind: "media",
          items: [{
            type: "image",
            src: mediaSrc(cover),
            width: cover.width ?? 300,
            height: cover.height ?? 300,
            aspect: 1,
            alt: cover.alt ?? b.title ?? "",
          }],
        },
        { kind: "title", text: b.title ?? b.externalId, chips: m.kind ? [{ label: m.kind }] : undefined },
        metrics.length > 0 && { kind: "metrics", items: metrics },
        view === "detail" && m.description && { kind: "text", content: m.description },
        { kind: "actions", items: [{ action: "link", icon: "external-link", label: "Spotify", url: b.url }] },
      ),
    };
  },
});
