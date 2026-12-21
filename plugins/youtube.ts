import { defineCapture, successful, visitRecords } from "bookmarkio/capture";
import { createHash } from "node:crypto";
import {
  blocks,
  definePlugin,
  formatCount,
  formatDuration,
  formatFull,
  mediaSrc,
  NeedsAuth,
  type Bookmark,
  type EnrichContext,
  type Feed,
  type Item,
  type MetricItem,
  type SyncContext,
  type TextRun,
  type View,
} from "bookmarkio";

const origin = "https://www.youtube.com";
const watch = (id: string) => origin + "/watch?v=" + encodeURIComponent(id);
type Page = SyncContext["page"];
// YouTube nests renderer variants inside JSON envelopes. Check the required shape at each boundary.
type Row = Record<string, any>;
type Client = { context: Row; key?: string; name: number; session?: string };

/** Metadata from playlist rows and watch pages. */
export type Meta = {
  channelId?: string;
  channelUrl?: string;
  channelHandle?: string; // Includes the leading @.
  channelAvatar?: string;
  subscribersText?: string; // As displayed on the watch page.
  durationSeconds?: number;
  durationText?: string;
  viewCount?: number; // Approximate when YouTube abbreviates the count.
  viewCountText?: string;
  likeCount?: number;
  liked?: true; // The signed-in account liked this video.
  publishedText?: string; // As displayed, often relative.
  autoCaptions?: true; // The transcript is YouTube's speech recognition, not the creator's captions.
  isShort: boolean;
  isLive: boolean; // Currently live.
  unavailable: boolean; // Visible but unplayable. YouTube can also hide rows entirely.
  playlistPosition?: number; // One-based, in the playlist where the item was first stored.
};

function field(data: any, key: string): any {
  if (!data || typeof data !== "object") return;
  if (key in data) return data[key];
  for (const child of Object.values(data)) {
    const value = field(child, key);
    if (value !== undefined) return value;
  }
}

function expected(label: string, value: unknown): never {
  const shape = value && typeof value === "object" ? Object.keys(value).slice(0, 12).join(", ") : typeof value;
  throw new Error(`YouTube expected ${label}, received ${shape || "empty object"}`);
}

function label(value?: Row): string | undefined {
  return value?.simpleText ?? value?.runs?.map((r: Row) => r.text).join("");
}

function check(status: number, url: string) {
  if ([401, 403].includes(status) || ["accounts.google.com", "consent.youtube.com"].includes(new URL(url).hostname))
    throw new NeedsAuth("Sign in to YouTube");
  if (status === 429) throw new Error("YouTube rate limited the request (429), stopping");
  if (status !== 200) throw new Error(`YouTube expected HTTP 200, received ${status}`);
}

/** work, or an error naming what was still awaited at the deadline: a page that never finishes must not hold the profile. */
function by<T>(deadline: number, what: string, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`YouTube gave no ${what} in time`)), deadline - Date.now());
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

async function open(page: Page, path: string) {
  const deadline = Date.now() + 15_000;
  await page.waitForTimeout(1000 + Math.random() * 1000);
  const response = await by(deadline, "response", page.goto(origin + path, { waitUntil: "commit" }));
  check(response?.status() ?? 0, page.url());
  // ytcfg near the top of the document says whether the session is signed in; a signed-out page's rest can take half a minute.
  const signedIn = await by(Math.min(deadline, Date.now() + 3000), "sign-in state", page.waitForFunction(() =>
    Array.from(document.scripts, s => s.textContent?.match(/"LOGGED_IN":(true|false)/)?.[1]).find(Boolean)).then(h => h.jsonValue()))
    .catch(e => { check(200, page.url()); throw e; }); // a script redirect to sign-in or consent
  if (signedIn === "false") throw new NeedsAuth("YouTube reports that the account is signed out");
  await by(deadline, "complete page", page.waitForLoadState("domcontentloaded"));
  // Camoufox isolates page globals. Read the same bootstrap JSON from its script elements.
  const isWatch = path.startsWith("/watch?");
  const { data, player, loggedIn, client } = await by(deadline, "page data", page.evaluate(watch => {
    const scripts = Array.from(document.scripts, script => script.textContent ?? "");
    const bootstrap = scripts.find(s => s.includes("var ytInitialData = "))?.match(/var ytInitialData = (\{.*\});\s*$/s);
    const player = watch && scripts.find(s => s.includes("var ytInitialPlayerResponse = "))
      ?.match(/var ytInitialPlayerResponse = (\{.*\});/s);
    const config = scripts.find(s => s.includes('ytcfg.set({') && s.includes('"INNERTUBE_CONTEXT"'))
      ?.match(/ytcfg\.set\((\{.*?\})\);/s);
    const cfg = config ? JSON.parse(config[1]!) : {};
    return { data: bootstrap ? JSON.parse(bootstrap[1]!) as Row : undefined, player: player ? JSON.parse(player[1]!) as Row : undefined, loggedIn: cfg.LOGGED_IN,
      client: { context: cfg.INNERTUBE_CONTEXT, key: cfg.INNERTUBE_API_KEY,
        name: cfg.INNERTUBE_CONTEXT_CLIENT_NAME, session: cfg.SESSION_INDEX } as Client };
  }, isWatch));
  if (loggedIn === false) throw new NeedsAuth("YouTube reports that the account is signed out");
  if (!data || loggedIn !== true) expected("signed-in ytcfg and ytInitialData", data);
  for (const alert of isWatch ? [] : data.alerts ?? []) {
    const error = alert.alertRenderer;
    if (error?.type !== "ERROR") continue;
    throw new Error(`YouTube ${path}: ${label(error.text) ?? "playlist unavailable"}`);
  }
  return { data, client, player };
}

async function* pages(page: Page, rows: unknown, client: Client) {
  const seen = new Set<string>();
  while (true) {
    if (!Array.isArray(rows)) expected("a list of renderer rows", rows);
    const continuation = (row: Row) => row.continuationItemRenderer ?? row.continuationItemViewModel;
    const marker = rows.find(continuation);
    yield rows.filter(row => !continuation(row)) as Row[];
    const more = marker && continuation(marker);
    if (!more) return;
    const token = field(more.continuationCommand?.innertubeCommand ?? more, "continuationCommand")?.token;
    const path = field(more, "apiUrl");
    if (typeof token !== "string" || path !== "/youtubei/v1/browse") expected("a browse continuation command", more);
    if (seen.has(token)) throw new Error("YouTube repeated a playlist continuation");
    seen.add(token);
    await page.waitForTimeout(1000 + Math.random() * 1000);
    const next = await post(page, path, { continuation: token }, client);
    if (next?.responseContext?.mainAppWebResponseContext?.loggedOut)
      throw new NeedsAuth("YouTube signed out during pagination");
    rows = field(next?.onResponseReceivedActions, "appendContinuationItemsAction")?.continuationItems;
    if (!Array.isArray(rows)) expected("appendContinuationItemsAction.continuationItems", next);
  }
}

/** An InnerTube call as the signed-in page makes it. */
async function post(page: Page, path: string, body: Row, client: Client): Promise<Row | undefined> {
  // Firefox isolates WebCrypto's typed arrays across the page boundary.
  const cookie = await page.evaluate(() => document.cookie.match(/(?:^|; )SAPISID=([^;]+)/)?.[1]);
  const now = Math.floor(Date.now() / 1000);
  const authorization = cookie && `SAPISIDHASH ${now}_${createHash("sha1").update(`${now} ${cookie} ${origin}`).digest("hex")}`;
  const next = await page.evaluate(async ({ path, body, client, authorization }) => {
    const { context, key } = client;
    const url = new URL(path, location.origin);
    if (key) url.searchParams.set("key", key);
    const headers: Record<string, string> = { "Content-Type": "application/json",
      "X-Youtube-Client-Name": String(client.name),
      "X-Youtube-Client-Version": context.client.clientVersion,
      "X-Goog-AuthUser": String(client.session ?? 0) };
    if (authorization) headers.Authorization = authorization;
    const response = await fetch(url, { method: "POST", headers, body: JSON.stringify({ context, ...body }) });
    return { status: response.status, url: response.url, data: response.ok && response.headers.get("content-type")?.includes("json")
      ? await response.json() : undefined };
  }, { path, body, client, authorization });
  check(next.status, next.url);
  return next.data;
}

/** The account menu's header names the signed-in channel. */
async function whoami({ page }: SyncContext) {
  const { client } = await open(page, "/");
  const header = field(await post(page, "/youtubei/v1/account/account_menu", {}, client), "activeAccountHeaderRenderer");
  const name = label(header?.accountName);
  return name ? { name, handle: label(header.channelHandle), avatar: largest(header.accountPhoto?.thumbnails) } : undefined;
}

async function feeds({ page }: SyncContext): Promise<Feed[]> {
  const { data, client } = await open(page, "/feed/playlists");
  const grid = field(data.contents, "richGridRenderer");
  const lists = new Map([["WL", "Watch later"], ["LL", "Liked videos"]]);
  for await (const rows of pages(page, grid?.contents, client)) for (const row of rows) {
    const card = row.richItemRenderer?.content?.lockupViewModel;
    const name = card?.metadata?.lockupMetadataViewModel?.title?.content;
    if (card?.contentType !== "LOCKUP_CONTENT_TYPE_PLAYLIST" || !card.contentId || !name)
      expected("a library playlist with contentId and title", card ?? row);
    lists.set(card.contentId, name);
  }
  return Array.from(lists, ([id, name]) => ({
    id,
    name,
    icon: id === "WL" ? "clock" : id === "LL" ? "thumbs-up" : "list",
  }));
}

// Custom playlist thumbnail variants can disappear while the video's standard poster stays available.
function stableThumbnail(url: string) {
  return url.replace(/^https:\/\/i\.ytimg\.com\/vi(?:_webp)?\/([\w-]+)\/hqdefault_custom_\d+\.(?:jpg|webp)(?:\?.*)?$/, "https://i.ytimg.com/vi/$1/hqdefault.jpg");
}

function largest(images?: Row[]): string | undefined {
  return images?.reduce<Row | undefined>((best, img) => !best || img.width > best.width ? img : best, undefined)?.url;
}

const relativeAge = /^(?:(?:Streamed|Premiered) )?(\d+)\s*([smhdwy]|mo|seconds?|minutes?|hours?|days?|weeks?|months?|years?)(?: ago)?$/;
const secondsPerUnit: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400, w: 604800, mo: 2592000, y: 31536000 };

export function youtubeCreatedAt(publishedText: unknown, savedAt: string): string | undefined {
  const match = typeof publishedText === "string" && relativeAge.exec(publishedText.trim());
  if (!match) return;
  const unit = match[2]!;
  const seconds = secondsPerUnit[unit.startsWith("mo") ? "mo" : unit[0]!]!;
  const date = new Date(Date.parse(savedAt) - Number(match[1]) * seconds * 1000);
  if (Number.isFinite(date.getTime())) return date.toISOString();
}

function video(row: Row, position: number, liked: boolean): Item<Meta> {
  const card = row.lockupViewModel;
  const v = row.playlistVideoRenderer ?? {};
  if (!row.playlistVideoRenderer && card?.contentType !== "LOCKUP_CONTENT_TYPE_VIDEO")
    expected("a playlistVideoRenderer or video lockupViewModel", row);
  const metadata = card?.metadata?.lockupMetadataViewModel;
  const thumbnail = card?.contentImage?.thumbnailViewModel;
  const texts: Row[] = metadata?.metadata?.contentMetadataViewModel?.metadataRows
    ?.flatMap((r: Row) => r.metadataParts?.map((p: Row) => p.text).filter(Boolean) ?? []) ?? [];
  const bylineParts: Row[] = metadata?.image
    ? metadata.metadata?.contentMetadataViewModel?.metadataRows?.[0]?.metadataParts ?? [] : [];
  const author = texts.find(t => field(t, "browseEndpoint")) ?? texts.find(t => t.commandRuns);
  const id = v.videoId ?? card?.contentId;
  const title = label(v.title) ?? metadata?.title?.content;
  if (!title || typeof id !== "string" || !id) expected("video id and title", card ?? v);
  const byline = v.shortBylineText?.runs?.[0];
  const channel = field(byline ?? author ?? metadata?.image, "browseEndpoint");
  const path = channel?.canonicalBaseUrl ?? byline?.navigationEndpoint?.commandMetadata?.webCommandMetadata?.url;
  const parts: string[] = label(v.videoInfo)?.split(/\s*\u2022\s*/) ?? texts.filter(t => t !== author).map(t => t.content);
  const badge = field(thumbnail?.overlays, "thumbnailBadgeViewModel");
  const durationText = label(v.lengthText) ?? badge?.text;
  const views = label(v.viewCountText) ?? parts?.find(s => /^([\d,.]+[KMB]?)(?: views?)?$/i.test(s) || /^no views$/i.test(s));
  const count = views?.replace(/,/g, "").match(/^([\d.]+)([KMB]?)/i);
  const unit: Record<string, number> = { K: 1e3, M: 1e6, B: 1e9 };
  const style = field(v.thumbnailOverlays, "thumbnailOverlayTimeStatusRenderer")?.style;
  const meta: Meta = {
    channelId: channel?.browseId,
    channelUrl: path ? new URL(path, origin).href : channel?.browseId ? origin + "/channel/" + channel.browseId : undefined,
    channelHandle: path?.match(/^\/(@[^/?#]+)/)?.[1],
    channelAvatar: largest(v.channelThumbnail?.thumbnails ?? field(metadata?.image, "avatarViewModel")?.image?.sources),
    durationSeconds: /^\d+$/.test(v.lengthSeconds) ? Number(v.lengthSeconds)
      : /^\d+(?::\d{2})+$/.test(durationText ?? "") ? durationText.split(":").reduce((sum: number, n: string) => sum * 60 + Number(n), 0) : undefined,
    durationText,
    viewCount: count ? Math.round(Number(count[1]) * (unit[count[2]!.toUpperCase()] ?? 1)) : /^no views$/i.test(views ?? "") ? 0 : undefined,
    viewCountText: views,
    publishedText: [label(v.publishedTimeText), ...parts].find(s => s && relativeAge.test(s.trim())),
    isShort: style === "SHORTS" || badge?.badgeStyle?.endsWith("_SHORTS") === true || Boolean(field(card?.rendererContext?.commandContext, "reelWatchEndpoint")) || Boolean(v.navigationEndpoint?.reelWatchEndpoint),
    isLive: style === "LIVE" || badge?.badgeStyle?.endsWith("_LIVE") === true || Boolean(v.badges?.some((b: Row) => b.metadataBadgeRenderer?.style === "BADGE_STYLE_TYPE_LIVE_NOW")),
    unavailable: v.isPlayable === false || /^\[(Private|Deleted) video\]$/i.test(title),
    playlistPosition: Number(label(v.index)) || position,
    liked: liked || undefined,
  };
  const image = largest(v.thumbnail?.thumbnails ?? thumbnail?.image?.sources);
  // ytimg serves the original asset at this path; sqp/rs select a resized variant.
  const thumbnailUrl = image && /^https:\/\/i\.ytimg\.com\/vi(?:_webp)?\//.test(image) ? image.split("?")[0] : image;
  const poster = thumbnailUrl ? stableThumbnail(thumbnailUrl) : undefined;
  const authorName = byline?.text ?? author?.content ?? (bylineParts.map(p => p.text?.content).filter(Boolean).join(", ") || undefined);
  return {
    externalId: id,
    url: watch(id),
    title,
    author: authorName,
    creator: authorName ? {
      name: authorName,
      handle: meta.channelHandle,
      url: meta.channelUrl,
      avatar: meta.channelAvatar,
    } : undefined,
    text: label(v.descriptionSnippet) ?? "",
    createdAt: youtubeCreatedAt(meta.publishedText, new Date().toISOString()),
    attachments: [
      ...(poster ? [{ type: "image" as const, url: poster }] : []),
      ...(meta.unavailable ? [] : [{ type: "video" as const, url: watch(id), poster, duration: meta.durationSeconds }]),
    ],
    meta,
    // Playlist rows carry no description or exact publish date; fetch has nothing to read for an unplayable one.
    partial: meta.unavailable ? undefined : true,
  };
}

async function* sync({ page, log }: SyncContext, feed: Feed) {
  const { data, client } = await open(page, "/playlist?list=" + encodeURIComponent(feed.id));
  const header = data.header?.playlistHeaderRenderer;
  const count = label(header?.numVideosText);
  const list = field(data.contents, "playlistVideoListRenderer");
  const sort = list?.sortFilterMenu?.sortFilterSubMenuRenderer?.subMenuItems?.find((s: Row) => s.selected)?.title;
  log(`${feed.name}: ${count ?? "unknown count"}, sort ${sort ?? "unspecified"}`);
  if (!list) {
    const message = label(field(data.contents, "messageRenderer")?.text);
    if ((header?.playlistId === feed.id && /^0\b/.test(count ?? "")) ||
      /^(?:no videos (?:in this playlist|yet)|this playlist (?:is empty|has no videos))\b/i.test(message ?? "")) return;
  }
  if ((list?.playlistId ?? header?.playlistId) !== feed.id) expected("the requested playlist id", list ?? header);
  const entries = list?.contents ?? field(data.contents, "itemSectionRenderer")?.contents;
  let position = 0, number = 0;
  for await (const rows of pages(page, entries, client)) {
    log(`${feed.name}: page ${++number}, ${rows.length} rows`);
    for (const row of rows) {
      yield video(row, ++position, feed.id === "LL");
    }
  }
}

function videoId(url: URL) {
  return url.hostname === "youtu.be" ? url.pathname.slice(1)
    : /(^|\.)youtube\.com$/.test(url.hostname) ? url.searchParams.get("v") ?? url.pathname.match(/^\/shorts\/([\w-]+)/)?.[1] : undefined;
}

async function fetchVideo({ page }: SyncContext, url: URL): Promise<Item<Meta> | undefined> {
  const id = videoId(url);
  if (!id) return;
  const path = "/watch?v=" + encodeURIComponent(id);
  const { data, player } = await open(page, path);
  const status = player?.playabilityStatus;
  if (status?.status !== "OK") {
    const reason = [status?.reason, label(field(status?.errorScreen, "subreason"))].join(" ");
    if (/private|deleted|removed|unavailable|no longer available/i.test(reason)) return;
    expected("OK or a known unavailable playabilityStatus (got " + (status?.status ?? "missing") + ")", status);
  }
  const v = player?.videoDetails;
  if (v?.videoId !== id || !v.title || !v.author || !v.channelId || typeof v.shortDescription !== "string")
    expected("videoDetails for the requested id with title, author, channelId and shortDescription", v);
  const m = player?.microformat?.playerMicroformatRenderer;
  const date = Date.parse(m?.publishDate ?? m?.uploadDate);
  if (!Number.isFinite(date)) expected("microformat publishDate or uploadDate", m);
  if (!/^\d+$/.test(v.lengthSeconds) || !/^\d+$/.test(v.viewCount)) expected("numeric lengthSeconds and viewCount", v);
  const owner = field(data.contents, "videoOwnerRenderer");
  const primary = field(data.contents, "videoPrimaryInfoRenderer");
  if (!owner || !primary) expected("watch page owner and primary info renderers", data.contents);
  const like = field(primary.videoActions, "likeButtonViewModel");
  const likes = m.likeCount ?? field(like, "accessibilityText")?.match(/([\d,]+) other people/i)?.[1]?.replaceAll(",", "");
  const seconds = Number(v.lengthSeconds);
  const channelUrl = m.ownerProfileUrl ?? origin + "/channel/" + v.channelId;
  const meta: Meta = {
    channelId: v.channelId,
    channelUrl,
    channelHandle: new URL(channelUrl).pathname.match(/^\/(@[^/]+)/)?.[1],
    channelAvatar: largest(owner.thumbnail?.thumbnails),
    subscribersText: label(owner.subscriberCountText),
    durationSeconds: seconds,
    durationText: formatDuration(seconds),
    viewCount: Number(v.viewCount),
    likeCount: /^\d+$/.test(likes) ? Number(likes) : undefined,
    liked: field(like, "likeStatus") === "LIKE" || field(like, "isToggled") === true || undefined,
    publishedText: label(primary.relativeDateText),
    isShort: m.canonicalUrl?.includes("/shorts/") ?? url.pathname.startsWith("/shorts/"),
    isLive: v.isLive === true || m.liveBroadcastDetails?.isLiveNow === true,
    unavailable: false,
  };
  const images = [...v.thumbnail?.thumbnails ?? [], ...m.thumbnail?.thumbnails ?? []];
  const image = largest(images.filter(i => i.url.includes("/maxresdefault."))) ?? largest(images);
  if (!image) expected("a watch page thumbnail", v.thumbnail);
  const poster = stableThumbnail(image);
  return {
    externalId: id,
    url: origin + path,
    title: v.title,
    author: v.author,
    creator: {
      name: v.author,
      handle: meta.channelHandle,
      url: meta.channelUrl,
      avatar: meta.channelAvatar,
    },
    text: v.shortDescription,
    createdAt: new Date(date).toISOString(),
    attachments: [
      { type: "image", url: poster },
      { type: "video", url: origin + path, poster, duration: seconds },
    ],
    meta,
  };
}

/** yt-dlp's formats for the captions in the video's own language: the creator's first, then YouTube's speech recognition, never a translation. */
export function captions(info: Row): { url: string; auto: boolean } | undefined {
  const own: Row = info.subtitles ?? {}, auto: Row = info.automatic_captions ?? {};
  const lang = info.language ?? Object.keys(auto).find((k) => k.endsWith("-orig"))?.slice(0, -5);
  const choices: [Row[] | undefined, boolean][] = [[own[lang], false], [auto[`${lang}-orig`], true], [auto[lang], true],
    ...Object.entries(own).filter(([k]) => k !== "live_chat").map(([, formats]): [Row[], boolean] => [formats, false])];
  for (const [formats, isAuto] of choices) {
    const url = formats?.find((f) => f.ext === "json3")?.url;
    if (url) return { url, auto: isAuto };
  }
}

/** The full description and transcript through yt-dlp, signed out, so every saved video is searchable whether or not it is downloaded. */
async function enrich(b: Bookmark<Meta>, ctx: EnrichContext): Promise<Partial<Item<Meta>> | undefined> {
  if (b.transcript || b.meta.unavailable || !Bun.which("yt-dlp")) return;
  const proc = Bun.spawn(["yt-dlp", "-J", "--no-playlist", "--", b.url], { stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  if ((await proc.exited) !== 0) {
    const error = err.match(/ERROR: (.*)/)?.[1] ?? "yt-dlp failed";
    if (/private video|no longer available|has been removed|confirm your age/i.test(error)) return { transcript: [] }; // nothing to read, now or later
    throw new Error(error);
  }
  const info = JSON.parse(out);
  const track = captions(info);
  const res = track && (await ctx.fetch(track.url));
  if (res && !res.ok) throw new Error(`YouTube captions: HTTP ${res.status}`);
  const events: Row[] = res ? ((await res.json()).events ?? []) : [];
  const transcript = events.flatMap((e) => {
    const text = e.segs?.map((s: Row) => s.utf8).join("").trim();
    return text && Number.isFinite(e.tStartMs) ? [{ start: e.tStartMs / 1000, end: e.dDurationMs > 0 ? (e.tStartMs + e.dDurationMs) / 1000 : undefined, text }] : [];
  });
  return {
    text: info.description ?? b.text,
    author: info.channel ?? b.author,
    transcript,
    meta: { ...b.meta, autoCaptions: track?.auto || undefined },
  };
}

function linkedRuns(text: string): TextRun[] {
  const runs: TextRun[] = [];
  for (const [i, part] of text.split(/(https?:\/\/[^\s<>"]*[^\s<>"'.,:;!?)\]])/).entries()) {
    if (!part) continue;
    runs.push(i % 2 ? { text: part.replace(/^https?:\/\/(www\.)?/, ""), url: part } : part);
  }
  return runs;
}

export const capture = defineCapture({
  cacheSize: 12,
  matches: ["https://www.youtube.com/*", "https://m.youtube.com/*", "https://music.youtube.com/*"],
  feeds: [{ id: "LL", name: "Liked videos" }, { id: "WL", name: "Watch later" }, { id: "playlist", name: "Playlists", lists: true }],
  responses: [
    { id: "action", path: "/youtubei/v1/(like/(like|removelike|dislike)|browse/edit_playlist|playlist/create)$", method: ["POST"], requestBody: ["target", "playlistId", "actions", "videoIds"] },
    { id: "videos", path: "/youtubei/v1/(player|browse|next|search|account/account_menu|reel/reel_item_watch)$" },
  ],
  setup(cap) {
    function remember(data: unknown) {
      const list = location.pathname === "/playlist" && new URL(location.href).searchParams.get("list");
      visitRecords(data, row => {
        const header = row.activeAccountHeaderRenderer;
        const handle = label(header?.channelHandle);
        if (handle) cap.identify({ handle, name: label(header.accountName), avatar: largest(header.accountPhoto?.thumbnails) });
        const v = row.videoDetails;
        if (v?.videoId && v.title) {
          const url = watch(v.videoId);
          const poster = largest(v.thumbnail?.thumbnails);
          cap.seen({ externalId: v.videoId, url, title: v.title, text: v.shortDescription ?? "", author: v.author,
            attachments: [...(poster ? [{ type: "image" as const, url: poster }] : []), { type: "video", url, poster }],
            meta: { channelId: v.channelId, durationSeconds: Number(v.lengthSeconds) || undefined, isLive: !!v.isLiveContent } }, true);
        }
        const renderer = row.videoRenderer ?? row.compactVideoRenderer;
        if (renderer?.videoId || row.playlistVideoRenderer || row.lockupViewModel?.contentType === "LOCKUP_CONTENT_TYPE_VIDEO") {
          const feeds = [];
          if ((row.playlistVideoRenderer || row.lockupViewModel) && (list === "WL" || list === "LL")) feeds.push(list);
          if (renderer?.likeStatus === "LIKE") feeds.push("LL");
          const toggle = field(renderer?.thumbnailOverlays, "thumbnailOverlayToggleButtonRenderer");
          if (toggle?.isToggled === true && toggle.untoggledIcon?.iconType === "WATCH_LATER") feeds.push("WL");
          try { cap.seen(video(renderer ? { playlistVideoRenderer: renderer } : row, 1, false), false, feeds); } catch { /* unavailable video */ }
          return true;
        }
      });
    }
    cap.observe("script", el => {
      const data = el.textContent?.match(/(?:var )?ytInitial(?:PlayerResponse|Data)\s*=\s*(\{.*\});?\s*$/s)?.[1];
      if (data) remember(JSON.parse(data));
    });
    cap.onResponse("videos", r => { if (successful(r)) remember(r.json()); });
    cap.onResponse("action", r => {
      if (!successful(r)) return;
      const req = r.requestJson() as Row;
      const result = r.json() as Row;
      if (!req || !result || result.status?.startsWith?.("STATUS_FAILED")) return;
      const change = (feed: string, id: string, add: boolean) => {
        if (typeof id !== "string" || !/^[\w-]{11}$/.test(id)) return;
        if (add) cap.saveRef(feed, id, watch(id));
        else cap.unsave(feed, id);
      };
      if (req.target?.videoId) change("LL", req.target.videoId, new URL(r.url).pathname.endsWith("/like"));
      const list = req.playlistId ?? result.playlistId;
      if (!list) return;
      const feed = list === "WL" || list === "LL" ? list : "playlist/" + list;
      for (const id of req.videoIds ?? []) change(feed, id, true);
      for (const action of req.actions ?? []) {
        if (action.action === "ACTION_ADD_VIDEO") change(feed, action.addedVideoId, true);
        if (action.action === "ACTION_REMOVE_VIDEO" && action.removedVideoId) change(feed, action.removedVideoId, false);
      }
    });
  },
});

export default definePlugin<Meta>({
  id: "youtube",
  name: "YouTube",
  loginUrl: "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F",
  whoami,
  feeds,
  sync,
  fetch: fetchVideo,
  enrich,
  full: ["Full description", "Exact publish date", "Like count"],
  match(url) {
    const id = videoId(url);
    return id ? { externalId: id, url: watch(id) } : undefined;
  },
  // A pasted link becomes the same bookmark a sync would store, so the two merge. The public page gives no duration or views.
  async read(url, ctx) {
    const id = videoId(url);
    if (!id) return;
    const page = await ctx.page();
    const poster = page.image ? stableThumbnail(page.image) : undefined;
    return {
      externalId: id,
      url: watch(id),
      title: page.title,
      author: page.author,
      creator: page.author ? { name: page.author } : undefined,
      text: page.description ?? "",
      attachments: [
        ...(poster ? [{ type: "image" as const, url: poster }] : []),
        { type: "video", url: watch(id), poster },
      ],
      meta: { isShort: url.pathname.startsWith("/shorts/"), isLive: false, unavailable: false },
    };
  },
  merge(stored, fresh) {
    if (!fresh.transcript && stored.meta.autoCaptions) {
      return {
        meta: {
          isShort: false,
          isLive: false,
          unavailable: false,
          ...fresh.meta,
          autoCaptions: stored.meta.autoCaptions,
        },
      };
    }
  },
  timestampUrl(url, seconds) {
    url.searchParams.set("t", String(seconds));
    return url;
  },
  render(b, view): View {
    const m = b.meta;
    const detail = view === "detail";
    const image = !m.unavailable ? b.attachments.find((a) => a.type === "image") : undefined;
    const badge = m.isLive ? "LIVE" : m.isShort ? "Short" : m.durationText ?? (m.durationSeconds != null ? formatDuration(m.durationSeconds) : undefined);
    const src = image ? stableThumbnail(mediaSrc(image)) : undefined;
    const videoIdx = b.attachments.findIndex((a) => a.type === "video");
    const video = videoIdx >= 0 ? b.attachments[videoIdx] : undefined;
    const playable = detail && !!video && !video.path && !m.unavailable;
    const liked = !!(m.liked || b.collections.includes("Liked videos"));
    const created = b.createdAt && !Number.isNaN(Date.parse(b.createdAt)) ? b.createdAt : undefined;
    const publishedText = !created && m.publishedText && m.publishedText !== m.viewCountText ? m.publishedText : undefined;
    const countFmt = detail ? formatFull : formatCount;

    const metrics: MetricItem[] = [
      ...(m.viewCount != null
        ? [{ value: `${countFmt(m.viewCount)} ${m.viewCount === 1 ? "view" : "views"}`, title: `${formatFull(m.viewCount)} views` }]
        : []),
      ...(created ? [{ time: created }] : publishedText ? [{ label: publishedText }] : []),
      ...(liked || m.likeCount != null
        ? [{
            icon: "thumbs-up" as const,
            value: m.likeCount || undefined,
            label: liked ? "Liked" : "Likes",
            tone: liked ? ("red" as const) : undefined,
            active: liked || undefined,
          }]
        : []),
    ];

    const channel = b.creator?.name ?? b.author ?? m.channelHandle;
    const titleBlock = b.title ? { kind: "title" as const, text: b.title, tone: m.unavailable ? ("muted" as const) : undefined } : undefined;

    if (!detail) {
      return {
        layout: "media-aside",
        blocks: blocks(
          {
            kind: "media",
            items: [{ type: "image", src, aspect: 16 / 9, fit: "cover", badge }],
          },
          titleBlock,
          channel && { kind: "text", content: channel, tone: "muted" },
          metrics.length > 0 && { kind: "metrics", items: metrics },
        ),
      };
    }

    const mediaBlock = video?.path
      ? { kind: "media" as const, items: [{ type: "video" as const, src: mediaSrc(video), poster: src, aspect: 16 / 9 }] }
      : {
          kind: "media" as const,
          items: [
            {
              type: playable ? ("video" as const) : ("image" as const),
              src: playable ? undefined : src,
              poster: playable ? src : undefined,
              playAttachment: playable ? videoIdx : undefined,
              url: b.url,
              aspect: 16 / 9,
              fit: "cover" as const,
              badge,
            },
          ],
        };

    return {
      blocks: blocks(
        mediaBlock,
        titleBlock,
        channel && {
          kind: "header",
          author: {
            name: channel,
            url: b.creator?.url ?? m.channelUrl,
            avatar: b.creator?.avatar ?? m.channelAvatar,
          },
          subtitle: m.subscribersText,
        },
        metrics.length > 0 && { kind: "metrics", items: metrics },
        b.text && { kind: "text", content: linkedRuns(b.text) },
      ),
    };
  },
});
