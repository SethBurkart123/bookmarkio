import { createHash } from "node:crypto";
import { label as caption, nodes, type PluginNode, mediaSrc, NeedsAuth, type Bookmark, type Feed, type Item, type Plugin, type SyncContext } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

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
  const watch = path.startsWith("/watch?");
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
  }, watch));
  if (loggedIn === false) throw new NeedsAuth("YouTube reports that the account is signed out");
  if (!data || loggedIn !== true) expected("signed-in ytcfg and ytInitialData", data);
  for (const alert of watch ? [] : data.alerts ?? []) {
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
  return Array.from(lists, ([id, name]) => ({ id, name }));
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

function video(row: Row, position: number, liked: boolean): Item {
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
  return { externalId: id, url: watch(id),
    title, author: byline?.text ?? author?.content ?? (bylineParts.map(p => p.text?.content).filter(Boolean).join(", ") || undefined), text: label(v.descriptionSnippet) ?? "",
    createdAt: youtubeCreatedAt(meta.publishedText, new Date().toISOString()),
    attachments: [...thumbnailUrl ? [{ type: "image" as const, url: stableThumbnail(thumbnailUrl) }] : [], ...meta.unavailable ? [] : [{ type: "video" as const, url: watch(id) }]], meta,
    // Playlist rows carry no description or exact publish date; fetch has nothing to read for an unplayable one.
    partial: meta.unavailable ? undefined : true };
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

async function fetchVideo({ page }: SyncContext, url: URL): Promise<Item | undefined> {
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
    channelId: v.channelId, channelUrl, channelHandle: new URL(channelUrl).pathname.match(/^\/(@[^/]+)/)?.[1],
    channelAvatar: largest(owner.thumbnail?.thumbnails), subscribersText: label(owner.subscriberCountText),
    durationSeconds: seconds,
    durationText: clock(seconds),
    viewCount: Number(v.viewCount), likeCount: /^\d+$/.test(likes) ? Number(likes) : undefined,
    liked: field(like, "likeStatus") === "LIKE" || field(like, "isToggled") === true || undefined,
    publishedText: label(primary.relativeDateText),
    isShort: m.canonicalUrl?.includes("/shorts/") ?? url.pathname.startsWith("/shorts/"),
    isLive: v.isLive === true || m.liveBroadcastDetails?.isLiveNow === true, unavailable: false,
  };
  const images = [...v.thumbnail?.thumbnails ?? [], ...m.thumbnail?.thumbnails ?? []];
  const image = largest(images.filter(i => i.url.includes("/maxresdefault."))) ?? largest(images);
  if (!image) expected("a watch page thumbnail", v.thumbnail);
  return { externalId: id, url: origin + path, title: v.title, author: v.author, text: v.shortDescription,
    createdAt: new Date(date).toISOString(), attachments: [{ type: "image", url: stableThumbnail(image) }, { type: "video", url: origin + path }], meta };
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
async function enrich(b: Bookmark): Promise<Partial<Item> | undefined> {
  if (b.transcript || (b.meta as Meta).unavailable || !Bun.which("yt-dlp")) return;
  const proc = Bun.spawn(["yt-dlp", "-J", "--no-playlist", "--", b.url], { stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  if ((await proc.exited) !== 0) {
    const error = err.match(/ERROR: (.*)/)?.[1] ?? "yt-dlp failed";
    if (/private video|no longer available|has been removed|confirm your age/i.test(error)) return { transcript: [] }; // nothing to read, now or later
    throw new Error(error);
  }
  const info = JSON.parse(out);
  const track = captions(info);
  const res = track && (await fetchPublic(track.url));
  if (res && !res.ok) throw new Error(`YouTube captions: HTTP ${res.status}`);
  const events: Row[] = res ? ((await res.json()).events ?? []) : [];
  const transcript = events.flatMap((e) => {
    const text = e.segs?.map((s: Row) => s.utf8).join("").trim();
    return text && Number.isFinite(e.tStartMs) ? [{ start: e.tStartMs / 1000, end: e.dDurationMs > 0 ? (e.tStartMs + e.dDurationMs) / 1000 : undefined, text }] : [];
  });
  return { text: info.description ?? b.text, author: info.channel ?? b.author, transcript, meta: { autoCaptions: track?.auto || undefined } };
}

const pad = (n: number) => String(n).padStart(2, "0");
/** 75 → "1:15", 3675 → "1:01:15". */
const clock = (seconds: number) => {
  const s = Math.floor(seconds), m = Math.floor(s / 60);
  return (m >= 60 ? Math.floor(m / 60) + ":" + pad(m % 60) : m) + ":" + pad(s % 60);
};
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat();
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const UNITS = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]] as const;
const ago = (date: Date) => {
  const seconds = (date.getTime() - Date.now()) / 1000;
  const [unit, size] = UNITS.find(([, size]) => Math.abs(seconds) >= size) ?? UNITS[5];
  return relative.format(Math.round(seconds / size), unit);
};
const download = '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"><path d="M12 15V3 M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4 M7 10l5 5 5-5"/></svg>';
const thumbUp = (liked: boolean) => `<svg class="icon" viewBox="0 0 24 24" fill="${liked ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.75"><path d="M7 10v12 M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/></svg>`;
const linked = (text: string): PluginNode[] =>
  text.split(/(https?:\/\/[^\s<>"]*[^\s<>"'.,:;!?)\]])/).map((part, i) =>
    i % 2 ? { kind: "text", text: part.replace(/^https?:\/\/(www\.)?/, ""), action: { kind: "link", url: part } } : caption(part));

export default {
  id: "youtube",
  name: "YouTube",
  loginUrl: "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F",
  whoami,
  feeds,
  sync,
  fetch: fetchVideo,
  enrich,
  full: ["Full description", "Exact publish date", "Like count"],
  // A pasted link becomes the same bookmark a sync would store, so the two merge. The public page gives no duration or views.
  fromUrl(url, page) {
    const id = videoId(url);
    if (!id) return;
    return {
      externalId: id, url: watch(id), title: page.title, author: page.author, text: page.description ?? "",
      attachments: [...page.image ? [{ type: "image" as const, url: page.image }] : [], { type: "video", url: watch(id) }],
      meta: { isShort: url.pathname.startsWith("/shorts/") },
    };
  },
  // Card: thumbnail beside the text, stacked once the text would get narrower than 55%. Detail: everything at full width.
  css: `
.youtube-card { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px 12px; }
.youtube-card > .youtube-thumb { flex: 1 1 168px; }
.youtube-info { flex: 999 1 0; min-width: 55%; }
.youtube-info > .meta { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.youtube-watch { display: block; }
.youtube-video { overflow: hidden; border-radius: 12px; }
button.youtube-watch { width: 100%; padding: 0; border: 0; cursor: pointer; }
.youtube-transcript time { margin-right: 8px; color: var(--muted-foreground); font-variant-numeric: tabular-nums; }
.youtube-thumb { position: relative; aspect-ratio: 16 / 9; overflow: hidden; border-radius: 12px; background: var(--muted); }
/* Outranks the shared img rule's height: auto; cover crops the bars baked into 4:3 hqdefault. */
.plugin-body .youtube-thumb img:not(.avatar) { position: absolute; inset: 0; height: 100%; }
.youtube-badge, .youtube-play { position: absolute; color: #fff; background: rgb(0 0 0 / 0.65); }
.youtube-badge { right: 6px; bottom: 6px; padding: 0 4px; border-radius: 4px; font-size: 12px; font-weight: 500; line-height: 18px; font-variant-numeric: tabular-nums; }
.youtube-play { inset: 0; display: flex; align-items: center; gap: 8px; width: max-content; height: 40px; margin: auto; padding: 0 16px; border-radius: 9999px; font-size: 14px; font-weight: 500; }
.plugin-body .youtube-play .icon { width: 18px; height: 18px; color: inherit; }
[aria-busy="true"] > .youtube-play { visibility: hidden; }
.plugin-body .youtube-title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; font-size: 15px; font-weight: 500; }
.plugin-body .youtube-off .youtube-title { color: var(--muted-foreground); }
.plugin-body .metrics .youtube-liked { color: var(--tag-red); }
.plugin-body .youtube-liked .icon { fill: currentColor; }
.youtube-detail > * + * { margin-top: 12px; }
.plugin-body[data-view="detail"] .youtube-title { display: block; font-size: 18px; font-weight: 600; }
.youtube-by { display: flex; align-items: center; gap: 12px; }
.plugin-body .youtube-by .avatar { width: 40px; height: 40px; border-radius: 9999px; }
.plugin-body .youtube-by a { color: inherit; font-weight: 500; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const image = !m.unavailable && b.attachments.find((a) => a.type === "image");
    const badge = m.isLive ? "LIVE" : m.isShort ? "Short" : m.durationText;
    const detail = view === "detail";
    const count = detail ? full : compact;
    const created = b.createdAt ? new Date(b.createdAt) : undefined;
    const published = created && !isNaN(created.getTime()) ? detail ? day.format(created) : ago(created)
      : m.publishedText !== m.viewCountText ? m.publishedText : undefined;
    const liked = !!(m.liked || b.collections.includes("Liked videos"));
    const metrics = nodes(
      m.viewCount != null && caption(`${count.format(m.viewCount)} ${m.viewCount === 1 ? "view" : "views"}`),
      published ? { kind: "text", role: "time", text: published } : undefined,
      (liked || m.likeCount != null) && {
        kind: "row", className: liked ? "youtube-liked" : undefined, style: { gap: 4, align: "center", tone: liked ? "negative" : "muted" }, children: nodes(
          { kind: "svg", svg: thumbUp(liked), alt: liked ? "Liked" : "Likes", style: { width: 16, height: 16 } },
          m.likeCount ? caption(count.format(m.likeCount)) : undefined),
      });
    const facts: PluginNode | undefined = metrics.length ? { kind: "row", className: "metrics",
      style: { align: "center", wrap: true, gap: 16, tone: "muted", fontSize: detail ? 14 : 13 }, children: metrics } : undefined;
    const channel = b.author ?? m.channelHandle;
    const src = image ? stableThumbnail(mediaSrc(image)) : undefined;
    const at = b.attachments.findIndex(a => a.type === "video");
    const video = b.attachments[at];
    const playable = detail && video && !video.path && !m.unavailable;
    const thumb: PluginNode = {
      kind: "overlay", className: "youtube-thumb", style: { aspect: 16 / 9, radius: 12, background: "muted" },
      action: playable ? { kind: "play", index: at } : detail ? { kind: "link", url: b.url } : undefined,
      alt: detail ? (playable ? "Download and play " : "Watch ") + b.title : undefined,
      children: nodes(src && { kind: "image", src, style: { aspect: 16 / 9, fit: "cover" } },
        badge && { kind: "text", text: badge, className: "youtube-badge", style: { anchor: "bottom-right", background: "scrim", paddingX: 4, radius: 4, fontSize: 12 } },
        playable && { kind: "row", className: "youtube-play", style: { anchor: "center", align: "center", background: "scrim", paddingX: 16, radius: 20, gap: 8 },
          children: [{ kind: "svg", svg: download, style: { width: 18, height: 18 } }, caption("Download")] }),
    };
    const title: PluginNode = { kind: "text", role: "heading", text: b.title, className: "youtube-title",
      style: { fontSize: detail ? 18 : 15, weight: detail ? 600 : 500, tone: m.unavailable ? "muted" : undefined, lines: detail ? undefined : 2 } };
    if (!detail) return {
      kind: "row", className: "youtube-card", style: { wrap: true, gap: 12 }, children: [thumb, {
        kind: "column", className: "youtube-info", style: { grow: true },
        children: nodes(title, channel && caption(channel, { tone: "muted", fontSize: 14 }), facts),
      }],
    };
    const by: PluginNode | undefined = channel ? { kind: "row", className: "youtube-by", style: { gap: 12, align: "center" },
      children: nodes(m.channelAvatar && { kind: "image", className: "avatar", src: m.channelAvatar, style: { width: 40, height: 40, radius: 20 } },
        { kind: "column", children: nodes({ kind: "text", text: channel, style: { weight: 500 }, action: m.channelUrl ? { kind: "link", url: m.channelUrl } : undefined },
          m.subscribersText && caption(m.subscribersText, { fontSize: 14, tone: "muted" })) }) } : undefined;
    return { kind: "column", style: { gap: 12 }, children: nodes(
      video?.path ? { kind: "video", src: mediaSrc(video), poster: src, style: { aspect: 16 / 9, radius: 12 } } : thumb,
      title, by, facts, b.text && { kind: "text", className: "text", children: linked(b.text) },
      !!b.transcript?.length && { kind: "disclosure", text: m.autoCaptions ? "Transcript (auto-generated)" : "Transcript",
        children: b.transcript.map(c => ({ kind: "row", style: { gap: 8 }, children: [caption(clock(c.start), { tone: "muted" }), caption(c.text)] })) }),
    };
  },
} satisfies Plugin;
