import { createHash } from "node:crypto";
import { html, mediaSrc, NeedsAuth, type Attachment, type Feed, type Item, type Plugin, type SyncContext } from "../src/contracts";

const origin = "https://www.youtube.com";
type Page = SyncContext["page"];
// YouTube nests renderer variants inside JSON envelopes. Check the required shape at each boundary.
type Row = Record<string, any>;
type Client = { context: Row; key?: string; name: number; session?: string };

/** Playlist row metadata. Optional values are absent when YouTube omits them. */
export type Meta = {
  channelId?: string;
  channelUrl?: string;
  channelHandle?: string; // Includes the leading @.
  channelAvatar?: string;
  durationSeconds?: number;
  durationText?: string;
  viewCount?: number; // Approximate when YouTube abbreviates the count.
  viewCountText?: string;
  publishedText?: string; // As displayed, often relative.
  isShort: boolean; // True when the row identifies a Short.
  isLive: boolean; // Currently live.
  unavailable: boolean; // Visible but unplayable. YouTube can also hide rows entirely.
  playlistPosition: number; // One-based, in the playlist where the item was first stored.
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
  if ([401, 403].includes(status) || new URL(url).hostname === "accounts.google.com")
    throw new NeedsAuth("Sign in to YouTube to read this playlist");
  if (status === 429) throw new Error("YouTube rate limited the request (429), stopping");
  if (status !== 200) throw new Error(`YouTube expected HTTP 200, received ${status}`);
}

async function open(page: Page, path: string) {
  await page.waitForTimeout(1000 + Math.random() * 1000);
  const response = await page.goto(origin + path, { waitUntil: "domcontentloaded" });
  check(response?.status() ?? 0, page.url());
  // Camoufox isolates page globals. Read the same bootstrap JSON from its script elements.
  const { data, loggedIn, client } = await page.evaluate(() => {
    const scripts = Array.from(document.scripts, script => script.textContent ?? "");
    const bootstrap = scripts.find(s => s.includes("var ytInitialData = "))?.match(/var ytInitialData = (\{.*\});\s*$/s);
    const config = scripts.find(s => s.includes('ytcfg.set({') && s.includes('"INNERTUBE_CONTEXT"'))
      ?.match(/ytcfg\.set\((\{.*?\})\);/s);
    const cfg = config ? JSON.parse(config[1]!) : {};
    return { data: bootstrap ? JSON.parse(bootstrap[1]!) as Row : undefined, loggedIn: cfg.LOGGED_IN,
      client: { context: cfg.INNERTUBE_CONTEXT, key: cfg.INNERTUBE_API_KEY,
        name: cfg.INNERTUBE_CONTEXT_CLIENT_NAME, session: cfg.SESSION_INDEX } as Client };
  });
  if (loggedIn === false) throw new NeedsAuth("YouTube reports that the account is signed out");
  if (!data || loggedIn !== true) expected("signed-in ytcfg and ytInitialData", data);
  for (const alert of data.alerts ?? []) {
    const error = alert.alertRenderer;
    if (error?.type !== "ERROR") continue;
    if (/private|does not exist|sign in|access/i.test(label(error.text) ?? ""))
      throw new NeedsAuth("YouTube denied access to the requested playlist");
    expected("a playlist without an error alert", error);
  }
  return { data, client };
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
    // Firefox isolates WebCrypto's typed arrays across the page boundary.
    const cookie = await page.evaluate(() => document.cookie.match(/(?:^|; )SAPISID=([^;]+)/)?.[1]);
    const now = Math.floor(Date.now() / 1000);
    const authorization = cookie && `SAPISIDHASH ${now}_${createHash("sha1").update(`${now} ${cookie} ${origin}`).digest("hex")}`;
    const next = await page.evaluate(async ({ path, token, client, authorization }) => {
      const { context, key } = client;
      const url = new URL(path, location.origin);
      if (key) url.searchParams.set("key", key);
      const headers: Record<string, string> = { "Content-Type": "application/json",
        "X-Youtube-Client-Name": String(client.name),
        "X-Youtube-Client-Version": context.client.clientVersion,
        "X-Goog-AuthUser": String(client.session ?? 0) };
      if (authorization) headers.Authorization = authorization;
      const response = await fetch(url, { method: "POST", headers, body: JSON.stringify({ context, continuation: token }) });
      return { status: response.status, url: response.url, data: response.ok && response.headers.get("content-type")?.includes("json")
        ? await response.json() : undefined };
    }, { path, token, client, authorization });
    check(next.status, next.url);
    if (next.data?.responseContext?.mainAppWebResponseContext?.loggedOut)
      throw new NeedsAuth("YouTube signed out during pagination");
    rows = field(next.data?.onResponseReceivedActions, "appendContinuationItemsAction")?.continuationItems;
    if (!Array.isArray(rows)) expected("appendContinuationItemsAction.continuationItems", next.data);
  }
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
  // Only Liked videos lists newest first; Watch later and playlists are in the user's manual order.
  return Array.from(lists, ([id, name]) => ({ id, name, unordered: id !== "LL" }));
}

function largest(images?: Row[]): string | undefined {
  return images?.reduce<Row | undefined>((best, img) => !best || img.width > best.width ? img : best, undefined)?.url;
}

function video(row: Row, position: number): Item {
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
  const parts: string[] = label(v.videoInfo)?.split(/\s*•\s*/) ?? texts.filter(t => t !== author).map(t => t.content);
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
    publishedText: label(v.publishedTimeText) ?? parts?.find(s => /ago|^\d+[smhdwy]$/i.test(s)),
    isShort: style === "SHORTS" || badge?.badgeStyle?.endsWith("_SHORTS") === true || Boolean(field(card?.rendererContext?.commandContext, "reelWatchEndpoint")) || Boolean(v.navigationEndpoint?.reelWatchEndpoint),
    isLive: style === "LIVE" || badge?.badgeStyle?.endsWith("_LIVE") === true || Boolean(v.badges?.some((b: Row) => b.metadataBadgeRenderer?.style === "BADGE_STYLE_TYPE_LIVE_NOW")),
    unavailable: v.isPlayable === false || /^\[(Private|Deleted) video\]$/i.test(title),
    playlistPosition: Number(label(v.index)) || position,
  };
  const image = largest(v.thumbnail?.thumbnails ?? thumbnail?.image?.sources);
  // ytimg serves the original asset at this path; sqp/rs select a resized variant.
  const thumbnailUrl = image && /^https:\/\/i\.ytimg\.com\/vi(?:_webp)?\//.test(image) ? image.split("?")[0] : image;
  return { externalId: id, url: origin + "/watch?v=" + encodeURIComponent(id),
    title, author: byline?.text ?? author?.content ?? (bylineParts.map(p => p.text?.content).filter(Boolean).join(", ") || undefined), text: label(v.descriptionSnippet) ?? "",
    attachments: thumbnailUrl ? [{ type: "image", url: thumbnailUrl }] : [], meta };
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
      yield video(row, ++position);
    }
  }
}

const attachment = (a: Attachment) =>
  a.type === "image" ? html`<img src="${mediaSrc(a)}" alt="" />`
  : a.type === "video" ? html`<video controls src="${mediaSrc(a)}"></video>`
  : html`<a href="${mediaSrc(a)}">${a.url}</a>`;

export default {
  id: "youtube",
  name: "YouTube",
  loginUrl: "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F",
  feeds,
  sync,
  render(b, view) {
    const attachments = view === "card" ? b.attachments.filter((a) => a.type === "image").slice(0, 1) : b.attachments;
    return html`
      ${b.title && html`<h3>${b.title}</h3>`}
      ${view === "detail" && b.author && html`<p>${b.author}</p>`}
      <p>${b.text}</p>
      ${attachments.map(attachment)}`;
  },
} satisfies Plugin;
