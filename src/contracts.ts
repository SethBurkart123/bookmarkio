import type { Page as BrowserPage } from "playwright-core";
import type { z } from "zod";
import { Html, html } from "./html";
import type { Author, IconName, SerializedView, View } from "./view";
export { Html, html } from "./html";
export {
  blocks,
  ICONS,
  iconSvg,
  linksToImage,
  normalizeView,
  serializeView,
  type ActionItem,
  type Author,
  type Block,
  type ChipItem,
  type CommentNode,
  type FactItem,
  type IconName,
  type MediaItem,
  type MetricItem,
  type PollOption,
  type SerializedBlock,
  type SerializedCommentNode,
  type SerializedView,
  type TextRun,
  type View,
} from "./view";

export type AccountStatus = "idle" | "syncing" | "paused" | "needs_auth";

export interface MediaPolicy {
  enabled: boolean;
  images: boolean;
  videos: boolean;
  other: boolean;
  maxMb: number;
}

/** The global policy lives in store.setting("media", DEFAULT_MEDIA_POLICY). */
/** How many partial posts one sync completes through fetch when Account.full is on. */
export const COMPLETE_PER_RUN = 40;

export const DEFAULT_MEDIA_POLICY: MediaPolicy = { enabled: true, images: true, videos: false, other: false, maxMb: 50 };

export interface Account {
  id: string; // also names its media folder
  plugin: string;
  /** The browser profile it is signed in on, shared with accounts of other plugins (one Google login covers them all). */
  profile: string;
  status: AccountStatus;
  lastError?: string;
  lastSyncedAt?: string;
  nextSyncAt?: number;
  media?: MediaPolicy; // overrides the global policy when set
  /** Off: the schedule skips it and nothing is deleted. A manual sync still runs. */
  enabled: boolean;
  feeds?: Feed[]; // the saved lists its plugin reported at the last run
  feedsOff?: string[]; // ids of feeds the user turned off; kept even while a feed is missing
  feedsDone?: string[]; // ids of feeds walked to their end at least once; only those stop early on known items
  resumeAfter?: Record<string, string>; // last new item in each interrupted incremental feed
  uid?: string; // set at creation, so a run can tell its account from a new one given the same id
  /** On: after each sync the runner completes its partial bookmarks through the plugin's fetch, a few per run. */
  full?: boolean;
  showBrowser?: boolean;
  /** Only while syncing, about once a second: the feed being walked, items checked in it, new items so far, and the completion pass once it runs. */
  progress?: { feed?: string; seen?: number; fresh: number; full?: { done: number; left: number } };
  identity?: Identity; // who the profile is signed in as, from the plugin's whoami at the last sync
  label?: string; // the user's own name for it
  /** "only": made by the browser extension the first time it saw this sign-in; it has no profile and headless sync skips it. */
  capture?: "only";
  captureSession?: string; // Only the originating page can identify a provisional account.
}

/** How an account is named everywhere: the user's label, else who it is signed in as, else "<Platform> account <n>" in creation order. */
export function accountName(a: Pick<Account, "id" | "plugin" | "label" | "identity">, platform: string) {
  return a.label ?? a.identity?.name ?? `${platform} account ${a.id === a.plugin ? 1 : a.id.slice(a.plugin.length + 1)}`;
}

export interface Identity {
  name: string;
  handle?: string;
  avatar?: string; // URL
}

export interface Attachment {
  type: "image" | "video" | "audio" | "other";
  url: string;
  copies?: Record<string, { path: string; bytes: number }>;
  quality?: number; // selected video height in pixels
  variants?: Record<number, string>; // direct video URLs by height
  path?: string; // relative to the media dir, once saved
  bytes?: number;
  width?: number;
  height?: number;
  alt?: string;
  poster?: string;
  duration?: number; // seconds
}

/** What a plugin yields for one saved post. */
export interface Item<Meta = Record<string, unknown>> {
  externalId: string;
  url: string;
  text: string;
  title?: string;
  author?: string;
  creator?: Author;
  site?: { name: string; icon?: string };
  createdAt?: string; // when it was posted
  savedAt?: string; // when the user saved it, if the platform says
  attachments?: Attachment[];
  meta?: Meta; // plugin-private structured data
  article?: { markdown: string; byline?: string; siteName?: string; wordCount: number; readingMinutes: number; archivedAt: string };
  pdf?: { text: string; pages?: number; status: "searchable" | "no-text" | "unavailable" };
  /** A video's spoken words, start in seconds; [] when it has none. Search covers it. */
  transcript?: { start: number; end?: number; text: string }[];
  /** Set by sync when fetch would add more (the rest of a thread, a description); a fetched item clears it. */
  partial?: true;
}

/** Yield a URL for the claiming plugin to index under the yielding account and feed. */
export type Handoff = { handoff: true; url: string; title?: string; folder?: string[]; savedAt?: string; tags?: string[]; note?: string };
export type SyncItem<Meta = Record<string, unknown>> = Item<Meta> | Handoff;

export interface Bookmark<Meta = Record<string, unknown>> extends Item<Meta> {
  needsPageRead?: true; // filed by handoff before reading public page metadata
  id: string; // `${accountId}:${externalId}`
  accountId: string;
  plugin: string;
  savedAt: string;
  attachments: Attachment[];
  meta: Meta;
  archived?: boolean;
  customCollections?: string[];
  collections: string[]; // names of the feeds it was found in
  tags: string[]; // added by the user or an agent
  note?: string;
}

// ---- plugins ----

/** One saved list on a platform: "Bookmarks", "Likes", a playlist. */
export interface Feed {
  id: string;
  name: string; // shown in the sidebar and stored on bookmarks
  icon?: IconName;
  unordered?: boolean; // not newest-saved-first, so every run walks the whole list
}

export interface SyncContext {
  page: BrowserPage; // on the account's signed-in profile
  account: Account;
  log(message: string): void;
  settings: Settings; // the plugin's own, from its `settings` declaration
}

/** Synchronous URL claim returned by Plugin.match(). */
export type MatchResult = string | boolean | { externalId: string; url?: string } | null | undefined | void;

export interface PublicContext {
  /** Public HTTP fetch with SSRF guard, default Bookmarkio User-Agent, and timeout (default 8s). */
  fetch(url: string | URL, init?: RequestInit): Promise<Response>;
  /** Fetch JSON with status check and optional Zod validation. */
  json<T = any>(url: string | URL, schema?: z.ZodType<T>, init?: RequestInit): Promise<T>;
  /** Fetch text with status check. */
  text(url: string | URL, init?: RequestInit): Promise<string>;
  /** Lazy public page Open Graph / HTML metadata; only fetches the page when called. */
  page(): Promise<LinkMeta>;
  /** Parse Markdown or HTML into sanitized rich HTML, plain text, and extracted attachments. */
  article(source: string, baseUrl: string, opts?: { html?: boolean; imageBase?: string; selector?: string; skip?: string }): { content?: string; text: string; attachments: Attachment[] };
  /** Build a fallback Item from page() metadata when a platform API fails. */
  fallback<Meta = Record<string, unknown>>(overrides?: Partial<Item<Meta>>): Promise<Item<Meta>>;
}

export interface EnrichContext extends Pick<PublicContext, "fetch" | "json" | "text"> {
  /** Capture a headless browser screenshot of the bookmark's web page. */
  screenshot(): Promise<Partial<Item> | undefined>;
  /** Render a local file preview (first page or frame) via QuickLook. */
  quickLook(): Promise<Partial<Item> | undefined>;
}

/** What a link's page says about itself (Open Graph, Twitter card and standard tags). URLs are absolute. */
export interface LinkMeta {
  isPdf?: boolean;
  extractArticle?(): Pick<Item, "article" | "attachments">;
  hasHtml?: boolean; // a successful HTML read; handoffs can claim a URL before fetching it
  url: string; // canonical, without fragment or tracking parameters
  title: string; // the page's, else its hostname
  siteName: string; // else the hostname
  description?: string;
  image?: string;
  video?: string;
  favicon?: string;
  author?: string;
  publishedAt?: string;
}

/** A plugin without loginUrl, feeds and sync (the built-in web plugin) has nothing to sign in to or sync: it gets no accounts. */
export interface Plugin<Meta = Record<string, unknown>> {
  id: string;
  name: string;
  loginUrl?: string;
  /** The platform's home page; names its icon when there is no `loginUrl`. */
  site?: string;
  /**
   * The account's saved lists. May look them up on the page (playlists).
   * The runner syncs each one; a post found in several feeds is one bookmark listing every feed name in `collections`.
   */
  feeds?(ctx: SyncContext): Feed[] | Promise<Feed[]>;
  /**
   * Yield one feed's items newest-saved first. Throw NeedsAuth when logged out; any other error counts as breakage.
   * The runner stops pulling a feed after 10 items in a row it already has from that feed, so a first sync may scroll to the end.
   */
  sync?(ctx: SyncContext, feed: Feed): AsyncIterable<SyncItem<Meta>>;
  importFile?(name: string, file: File): AsyncIterable<Handoff>;
  available?(): boolean; // local data is present
  /** A web browser whose bookmarks it reads; Settings lists it apart from platforms. */
  browser?: true;
  /** Who the page is signed in as. Called before feeds on each sync (which also follows each sign-in); a throw keeps the last answer. */
  whoami?(ctx: SyncContext): Promise<Identity | undefined>;
  /** Fast, pure URL match (no network). Returns externalId, { externalId, url }, true, or undefined/false. */
  match?(url: URL): MatchResult;
  /** Optional host-agnostic probe (Mastodon, Discourse, custom-domain Substack). Runs only if no plugin's match() claimed the URL. */
  probe?(url: URL, ctx: PublicContext): Promise<Item<Meta> | undefined>;
  /** Public read (no browser login). Used on add/preview, handoff resolution, and public refresh. */
  read?(url: URL, ctx: PublicContext): Promise<Item<Meta> | undefined>;
  /**
   * One post, complete (a thread, exact dates), read through the signed-in page: refreshes a stored post and reads pasted links.
   * undefined when the post is gone or the URL is not this plugin's. Throw NeedsAuth when logged out.
   */
  fetch?(ctx: SyncContext, url: URL, opts?: { replies?: boolean }): Promise<Item<Meta> | undefined>;
  /**
   * Refresh strategy:
   * - "auth": always refresh through signed-in fetch()
   * - "public": always refresh through public read()
   * - "auto": use fetch() when signed in, else fall back to public read()
   */
  refresh?: "auth" | "public" | "auto";
  /**
   * Fields a public/local read adds to a stored post (a transcript, a screenshot, QuickLook), without signing in.
   * The app calls it in the background, one post at a time.
   */
  enrich?(bookmark: Bookmark<Meta>, ctx: EnrichContext): Promise<Partial<Item<Meta>> | undefined>;
  /** Optional custom merge hook when refreshing/updating an existing bookmark. */
  merge?(stored: Bookmark<Meta>, fresh: Item<Meta>): Partial<Item<Meta>> | undefined;
  /** Optional timestamp deep-link formatter (default adds #t=<seconds>). */
  timestampUrl?(url: URL, seconds: number): URL;
  /** What fetch adds to a partial post, as 2–5 short noun phrases; without it Account.full has nothing to do. */
  full?: string[];
  /**
   * "card" is the entry in the timeline; "detail" is the opened post with everything saved about it.
   * Return a semantic View ({ blocks: [...] }) — mixing { kind: "custom", html } for custom sections —
   * or return html`` directly for a fully custom UI.
   */
  render(bookmark: Bookmark<Meta>, view: "card" | "detail"): View | Html | string;
  /** Optional CSS scoped automatically to [data-plugin="<id>"] for any custom HTML blocks. */
  css?: string;
  /** Its settings page: the app renders the fields and stores the values. */
  settings?: SettingField[];
}

// ---- settings and search plugins ----

/**
 * One field of a plugin's settings page. No plugin ships UI: the app renders the list and stores the values per plugin id.
 * reindex: changing it invalidates a search engine's index (its model), so the app rebuilds that index in the background.
 */
export type SettingField =
  | { key: string; label: string; reindex?: true; type: "select"; default: string; options: { value: string; label: string }[] }
  | { key: string; label: string; reindex?: true; type: "boolean"; default: boolean }
  | { key: string; label: string; reindex?: true; type: "number"; default: number; min?: number; max?: number; step?: number }
  | { key: string; label: string; reindex?: true; type: "text"; default: string; placeholder?: string };

/** A plugin's current values by field key, defaults filled in. */
export type Settings = Record<string, boolean | number | string>;

export type Moment = { start: number; end: number }; // a matching section of a video, in seconds
export type SearchHit = { id: string; moments?: Moment[] }; // best section first

export interface SearchContext {
  dir: string; // <HOME>/search/<id>/, created: the plugin's own, for whatever index or cache it keeps
  settings: Settings;
  log(message: string): void;
  signal: AbortSignal; // aborted when the user cancels the indexing this call belongs to
  /** The absolute path of an attachment's saved file; undefined when it was never downloaded. */
  mediaFile(attachment: Attachment): string | undefined;
}

/**
 * A way of searching, exported from a plugin file as `export const engine`, beside or instead of the default platform export.
 * It decides what it indexes (text, images, both) and keeps its index under ctx.dir. The app only orchestrates:
 * it feeds every enabled engine the library in batches, asks each on a query and fuses their answers by rank.
 */
export interface SearchEngine {
  id: string;
  name: string;
  settings?: SettingField[];
  /**
   * Adds or replaces these bookmarks. Must be idempotent and cheap for an unchanged bookmark: the app feeds the whole
   * library again on every start, when the engine is switched on and when a `reindex` setting changes, so the index is
   * its own record of what is done. A throw is logged and processing continues with the next batch.
   */
  index(bookmarks: Bookmark[], ctx: SearchContext): Promise<void>;
  remove(ids: string[], ctx: SearchContext): Promise<void>;
  /** At most limit matches, best first. May answer from a partly built index. */
  query(text: string, limit: number, ctx: SearchContext): Promise<SearchHit[]>;
}

/** Reorders the best matches of a query, exported from a plugin file as `export const reranker`. One at most is enabled. */
export interface Reranker {
  id: string;
  name: string;
  settings?: SettingField[];
  /** Candidate ids, best first. */
  rerank(query: string, candidates: Bookmark[], ctx: SearchContext): Promise<SearchHit[]>;
}

type Configurable = { id: string; name: string; settings?: SettingField[]; values: Settings };

export type SearchSelection = { engines?: string[]; weights?: Record<string, number>; reranker?: string | null };

export interface SearchState {
  /** Every engine: the enabled ones first, in the order they are asked. progress: only while its index is being built; eta: seconds left at the last 30s of pace, once there is 5s of it. error: its last failure, cleared by its next success. */
  engines: (Configurable & { enabled: boolean; weight: number; progress?: { done: number; total: number; eta?: number }; error?: string })[];
  rerankers: Configurable[];
  reranker?: string; // the enabled one's id
  semantic: SemanticState;
}

/**
 * The Semantic engine's models: the added ones and the presets. bytes: its download and index on disk, once it has any.
 * next: the model being added or switched to, with its download progress, then indexed as the engine's progress; error stops it.
 * Search keeps using the active model until next has indexed every bookmark.
 */
export interface SemanticState {
  models: { id: string; name: string; media: boolean; installed: boolean; active: boolean; bytes?: number }[];
  next?: { id: string; download?: { loaded: number; total: number }; error?: string };
}

export class NeedsAuth extends Error {
  override name = "NeedsAuth";
}

/** Where the UI loads an attachment from: the saved copy if there is one. */
export const mediaSrc = (a: Attachment) => (a.path ? `/media/${a.path}` : a.url);

// ---- sections ----

export interface CapturedResponse {
  method: string;
  url: string;
  status: number;
  contentType?: string;
  requestHeaders: Record<string, string>;
  postData?: string;
  bytes: number;
  file: string; // absolute path of the saved response body
}

export interface Capture {
  dir: string;
  sessionId?: string; // returned when keepOpen is true; pass back to browser_probe to run follow-up actions in the same tab
  closed?: boolean; // true when a persistent probe session was closed
  url?: string;
  title?: string;
  html: string; // path of the saved DOM
  screenshot: string; // path of a PNG of the page
  consoleErrors?: string[];
  responses: CapturedResponse[]; // JSON, GraphQL, multipart/streaming, raw document HTML, or error fetch/xhr responses
  log?: string[]; // messages logged by an optional probe script
  result?: unknown; // JSON-serializable return value of an optional probe script
  error?: string; // error thrown by an optional probe script (DOM/screenshot/responses are still saved)
}

export interface CaptureOptions {
  waitMs?: number;
  scrolls?: number;
  script?: string;
  keepOpen?: boolean;
  sessionId?: string;
  close?: boolean;
}

/** Snapshot saved automatically when a signed-in sync or fetch throws, before the page closes. */
export interface FailureCapture extends Capture {
  url: string;
  capturedAt: string;
  error?: string;
}

/** Browser profiles by name (`Account.profile`), not by account: every account in a profile shares its cookies and device. */
export interface Access {
  /** Opens a visible browser on the profile; resolves when the user closes it. */
  signIn(profile: string, url: string): Promise<void>;
  /** Runs fn headlessly by default. An undefined profile opens a disposable signed-out browser. A separate tab can join an active headless session on the same profile. */
  withPage<T>(profile: string | undefined, fn: (page: BrowserPage) => Promise<T>, opts?: { separateTab?: boolean; captureOnError?: string; visible?: boolean }): Promise<T>;
  capture(profile: string | undefined, url: string | undefined, opts?: CaptureOptions): Promise<Capture>;
  /** The last automatic failure snapshot for key (account id), if present and unexpired. */
  lastFailure?(key: string): Promise<FailureCapture | undefined>;
  /** Removes any saved failure snapshot for key (account id). */
  clearFailure?(key: string): Promise<void>;
  /** Deletes the profile with its identity and captures. */
  deleteProfile(profile: string): Promise<void>;
  /** Closes every open browser. */
  close(): Promise<void>;
}

export interface Media {
  /** Downloads the attachments the account's policy allows and stores their path/bytes on the bookmark. */
  save(bookmark: Bookmark): Promise<void>;
  qualities(bookmark: Bookmark, index: number): Promise<number[]>;
  /** Downloads one attachment whatever the policy says, its size limit too (the user asked to play it), and returns it with its path. Throws when it fails. */
  saveOne(bookmark: Bookmark, index: number, height?: number): Promise<Attachment>;
  /** Bytes on disk per account id. */
  usage(): Promise<Record<string, number>>;
  /** Deletes saved media for one account, or all of it. */
  delete(accountId?: string): Promise<void>;
}

/** The search core: built-in engines and rerankers plus those of loaded plugins. Which are enabled lives in store.setting("search"). */
export interface SearchIndex {
  /** Feeds the bookmark to every enabled engine ahead of any backlog; resolves once each has taken it. Never rejects: a failure is logged and is that engine's error. */
  upsert(bookmark: Bookmark): Promise<void>;
  remove(id: string): Promise<void>;
  /**
   * Bookmark hits, best match first: each enabled engine's answer fused by reciprocal rank (one engine: its order untouched),
   * then the enabled reranker over the top 50. An engine that throws is left out; the others answer.
   */
  search(query: string, limit?: number): Promise<SearchHit[]>;
  semanticMatches?(query: string, limit: number): Promise<SearchHit[]>;
  state(): Promise<SearchState>;
  /** engines: the enabled ids in the order they are asked; a newly enabled one indexes the library in the background. reranker null: none. Unknown ids throw. */
  set(change: SearchSelection): Promise<SearchState>;
  /** Feeds the whole library to one enabled engine, or to every enabled one, in the background behind single upserts. Also how a cancelled index resumes. */
  reindex(engine?: string): Promise<void>;
  /** Stops the engine's background indexing and drops its backlog; what it has indexed stays searchable. */
  cancel(engine: string): void;
  /** Adds a Hugging Face model to Semantic, or switches back to an added one, in the background; on a failed one, retries it. */
  useModel(id: string): void;
  /** Cancels the model being prepared, else deletes an added one's files. Throws for the active model. */
  removeModel(id: string): void;
}

export interface Sync {
  /** Starts the schedule. */
  start(): void;
  /** Syncs one account now. Records the outcome on the account; never throws. */
  run(accountId: string, completeScan?: { feed?: string }): Promise<void>;
  /** Stops the account's run at the next item or post, keeping what it stored; a queued run is dropped. Not a failure. */
  cancel(accountId: string): void;
  /** Dry run with the plugin freshly loaded from disk: nothing is stored. */
  test(accountId: string, limit?: number): Promise<{ feeds: { feed: Feed; items: SyncItem[] }[]; log: string[]; error?: string }>;
  /** Log lines of the account's last run. */
  log(accountId: string): string[];
}

// ---- HTTP API: the server implements it, the UI consumes it ----

export type AppEvent =
  | { type: "tags" }
  | { type: "plugins" }
  | { type: "account"; account: Account }
  | { type: "account.deleted"; id: string }
  | { type: "bookmark"; id: string; accountId: string }
  | { type: "search"; search: SearchState } // engines or the reranker changed, and about once a second while an index is being built
  | { type: "page"; page: PageSummary } // created or changed (title, icon, document, parent, position)
  | { type: "page.deleted"; ids: string[] }; // the page and every page under it

export type RenderedBookmark = Bookmark & { view: SerializedView; loadingFullPost?: boolean; memberships?: { account: string; plugin: string; collection: string; folder: string[] }[] };
export type BulkEdit = { ids: string[]; archived?: boolean; addTags?: string[]; removeTags?: string[]; delete?: boolean };
export type BookmarkSort = "posted" | "saved" | "title" | "author";

/** One pick of the library's filters, as the sidebar and the filter chips make them: a platform or one of its collections, a
 * tag, an author (exact, or part of a name), days posted or saved ("<from>..<to>"), a kind of media, inbox or archive. */
export type LibraryFilter = {
  plugin?: string; collection?: string; tag?: string; author?: string; not?: boolean; authorHas?: string; posted?: string; saved?: string; media?: Attachment["type"];
  status?: "inbox" | "archive";
};

// ---- databases ----

/** A database's own columns. Built-in ones (title, platform, tags, saved, …) come from the rows themselves and need no entry. */
export type DbPropertyType = "text" | "number" | "select" | "multi" | "date" | "checkbox" | "url";
export interface DbProperty {
  id: string; // never reused, so a removed column's values can't turn up under a new one
  name: string;
  type: DbPropertyType;
  options?: { value: string; color?: TagColor }[]; // select and multi
}
/**
 * Where a database's bookmarks come from, besides the ones added by hand:
 * library: what the library shows for these filters and search, newest saved first, at most `limit` (500 by default);
 * database: another database's rows, as one of its views filters them (its first view without `view`).
 */
export type DbSource =
  | { id: string; kind: "library"; filters: LibraryFilter[]; q?: string; limit?: number }
  | { id: string; kind: "database"; database: string; view?: string };
/** A view's filter on one property, as the data table's filter chips set it. */
export type DbFilterValue =
  | { kind: "text"; query: string; op?: "is" | "is not" | "contains" | "does not contain" | "starts with" | "ends with" | "is empty" | "is not empty" }
  | { kind: "options"; values: string[]; op?: "is" | "is not" }
  | { kind: "number"; min?: number; max?: number }
  | { kind: "date"; op?: "between" | "from" | "to"; from?: string; to?: string };
/** Rows matching it take its colour: the first rule that matches wins. */
export interface DbColorRule {
  id: string;
  property: string;
  value: DbFilterValue;
  color: TagColor;
}
export type DbLayout = "table" | "board" | "gallery" | "list" | "chart" | "timeline";
export interface DbView {
  id: string;
  name: string;
  layout: DbLayout;
  filters?: { id: string; value: DbFilterValue }[]; // every one must match
  sort?: { id: string; desc: boolean }[]; // the first decides, the next breaks its ties
  group?: string; // a property id; a board always groups (by its first select-like property when unset)
  hiddenGroups?: string[]; // group values left out (board columns, table and gallery sections)
  collapsed?: string[]; // sections shown folded
  hidden?: string[]; // property ids not shown
  order?: string[]; // property ids in the order shown; ones left out follow in their own order
  widths?: Record<string, number>; // table column widths, px
  lines?: Record<string, 1 | 2 | "wrap">; // table text fitting
  colors?: DbColorRule[];
  /** Gallery and board cards: the post's own card or the page's start, or none; and the gallery's tile size. */
  preview?: "content" | "none";
  size?: "small" | "medium" | "large";
  /** A chart counts rows per value of x (or adds up, averages, … a number property). */
  chart?: { type: "bar" | "hbar" | "line" | "area" | "pie" | "donut"; x: string; y?: { property: string; agg: "sum" | "avg" | "min" | "max" } };
  /** A timeline draws each row as a bar from its start date to its end date (a day when it has none), at a day, week, month or year scale. */
  timeline?: { start: string; end?: string; zoom?: "week" | "month" | "quarter" | "year"; table?: boolean };
}
/** A page of kind "database": its rows are bookmarks (from sources and added by hand) and its own child pages. */
export interface Database {
  sources: DbSource[];
  items: string[]; // bookmark ids added by hand, in the order added
  removed?: string[]; // bookmark ids a source brings that the user took out
  properties: DbProperty[];
  /** Values of the database's own properties, by row ("bookmark:<id>" or "page:<id>") then property id. */
  values: Record<string, Record<string, unknown>>;
  views: DbView[]; // at least one
}
export const rowKey = (kind: "bookmark" | "page", id: string) => `${kind}:${id}`;

/** A note page. Pages nest to any depth through parentId. */
export interface Page {
  id: string;
  parentId?: string; // absent: top level
  /** Set at creation, never changes. A folder holds children and no document (markdown ""). A database holds `database`, and
   * its child pages are its page rows. Absent: a page. */
  kind?: "folder" | "database";
  database?: Database; // a database's, and only its
  /** Counts saves of `database`; a save that names an older one is refused (409), so two editors never overwrite each other's changes unseen. */
  databaseRevision?: number;
  /** For a connection that may not see all of a database: names what was left out of this read; its edit sends it back. */
  databaseMask?: string;
  title: string; // "" is shown as "Untitled"
  icon?: string; // an emoji
  markdown: string; // the document; search matches it
  position: number; // order among siblings, ascending
  createdAt: string;
  updatedAt: string;
  revision?: number; // counts saves; absent is 0. An edit that names a revision is refused once the page has moved past it
  private?: true; // hidden, with every page under it, from AI connections other than admin
}
/** excerpt: the first ~200 characters of the page's plain text (markdown syntax stripped, inline references read as their titles, block ones dropped, whitespace collapsed); "" for a folder. */
export type PageSummary = Omit<Page, "markdown" | "database" | "databaseRevision" | "databaseMask"> & { excerpt: string };
export interface PageGraph {
  nodes: ({ kind: "page"; id: string; title: string; icon?: string } | { kind: "bookmark"; id: string; title: string; plugin: string })[];
  /** from is always a page id; to is a page id or a bookmark id as kind says. */
  edges: { from: string; to: string; kind: "page" | "bookmark" }[];
}

/** What an AI connection may do. Private pages stay hidden from all but admin, which may do anything, plugin code included. */
export interface Grant {
  bookmarks: { read: boolean; create: boolean; edit: boolean };
  notes: { read: Scope; create: Scope; edit: Scope; delete: Scope };
  admin: boolean;
}
/** Where a connection may do one thing to notes: true, every page; a list, only those pages and what is under them; false or [], nowhere. */
export type Scope = boolean | string[];
export const allows = (s: Scope) => s === true || (Array.isArray(s) && s.length > 0);
/** A client of POST /mcp, which sends its key as a Bearer token; only the key's hash is stored. */
export interface Connection {
  id: string;
  name: string;
  grant: Grant;
  createdAt: string;
  lastUsedAt?: string;
}

export const TAG_COLORS = ["red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "gray"] as const;
export type TagColor = (typeof TAG_COLORS)[number];
/** icon is a lucide icon name in kebab-case. */
export type TagStyle = { color?: TagColor; icon?: string };

export interface Facets {
  plugins: { id: string; name: string; count: number; collections: { name: string; count: number }[] }[];
  tags: ({ name: string; count: number } & TagStyle)[];
}

/**
 * Where plugins come from. A folder or file is live: its plugins load straight from disk, and the first location with an id wins.
 * A Git source is a catalogue: its plugins run only once installed, which copies them into the personal folder.
 */
export interface Source {
  kind: "folder" | "file" | "git";
  location: string; // an absolute path, or the Git URL
  name: string;
  removable: boolean; // the personal and bundled folders are not
  error?: string;
  /** active: loaded from here; shadowed: an earlier location has the same id; available, installed, update: a Git source's. */
  plugins: { id: string; name: string; kind?: "search"; description?: string; site?: string; state: "active" | "shadowed" | "available" | "installed" | "update" }[];
}

export type DeviceSyncProgress = {
  phase: "preparing" | "uploading_changes" | "uploading_media" | "downloading_changes" | "downloading_media";
  changesDone: number; changesTotal: number;
  filesDone: number; filesTotal: number;
  bytesDone: number; bytesTotal: number;
};
export type DeviceSyncState = {
  progress?: DeviceSyncProgress | null;
  remote: string | null; email: string | null; status: "disconnected" | "idle" | "syncing" | "error";
  lastSync: number | null; error: string | null;
  /** Who this device is signed in as, with the name and colour others see on carets. Absent on a server from before profiles. */
  user?: SyncPerson | null;
  /** The server's name, and whether pages sync as live documents there. */
  server?: { name: string; live: boolean } | null;
};
/** Someone with an account on a sync server. */
export type SyncPerson = { id: string; email: string; name: string; color: string; role: SyncRole };
export type SyncRole = "admin" | "member";
export type SyncRegistration = "open" | "invite" | "closed";
/** Someone on a sync server as its admins see them. */
export type SyncPersonDetail = SyncPerson & { createdAt: number | null; lastSeen: number | null };
export type SyncServerSettings = { name: string; registration: SyncRegistration; registrationLocked: boolean };
/** What a sync server says about itself before anyone signs in. */
export type SyncServerInfo = { name: string; version: string; protocol: number; registration: SyncRegistration; firstRun: boolean; features: string[] };
export type SyncDevice = { id: string; name: string; createdAt: number; lastSeen: number; current: boolean };
export type SyncInvite = { id: string; code?: string; hint: string; createdAt: number; expires: number; uses: number; maxUses: number };
/** This computer serving sync to phones and other computers. addresses: how they reach it, best first. */
export type Hosting = {
  enabled: boolean; port: number; running: boolean; error: string | null;
  addresses: { kind: "tailscale" | "tailscale-name" | "lan" | "local"; url: string; label: string }[];
};
/** A null limit is unlimited (self-hosted). */
export type SyncAccount = {
  email: string; plan: "free" | "pro" | "pro_plus"; trialEndsAt: number | null;
  storageBytes: number; storageLimitBytes: number | null; shareCount: number; shareLimit: number | null;
  billingEnabled: boolean; checkoutEnabled: boolean; portalEnabled: boolean; passwordResetEnabled: boolean;
};
/** subpages and indexing apply to a published page: the pages under it go with it, and search engines may list it. */
export type ShareOptions = { title?: string; description?: string; slug?: string; includeNotes?: boolean; subpages?: boolean; indexing?: boolean };
export type ShareInput = ShareOptions & (
  | { kind?: "source"; plugin: string; collection: string }
  | { kind: "tag" | "page"; targetId: string }
);
export type CollectionShare = Required<ShareOptions> & {
  id: string; url: string; kind: "source" | "tag" | "page"; plugin: string; collection: string; targetId: string;
};

// ---- page sharing (on the sync server) ----

/**
 * Roles on a shared page, weakest first. full also manages sharing; edit changes the page; comment and view read it
 * (Bookmarkio has no comments yet, so comment reads like view). "none" on a subpage removes someone a page above invited.
 * The sync server, the desktop app and the web app all read roles from here.
 */
export const SHARE_ROLES = ["view", "comment", "edit", "full"] as const;
export type ShareRole = (typeof SHARE_ROLES)[number];
export const ROLE_RANK: Record<ShareRole, number> = { view: 1, comment: 2, edit: 3, full: 4 };
export const isShareRole = (value: unknown): value is ShareRole => typeof value === "string" && value in ROLE_RANK;
/** Whether a role may change the page's document. */
export const canEdit = (role: ShareRole | "none" | null | undefined) => role === "edit" || role === "full";
export const ROLE_LABEL: Record<ShareRole, string> = { full: "Full access", edit: "Can edit", comment: "Can comment", view: "Can view" };
export type PageRef = { id: string; title: string; icon?: string };
/** inheritedFrom: the page above whose invite gives this role; overrides: the page above whose invite this page's role replaces. */
export type SharePerson = { email: string; name?: string; color?: string; role: ShareRole | "none"; inheritedFrom?: PageRef; overrides?: PageRef & { role: ShareRole }; pending: boolean; you: boolean };
/** What the Share panel shows for one page, as the person looking sees it. */
export type PageAccessPanel = {
  /** kind: a folder or a database, as on Page; absent for a page with a document. */
  page: PageRef & { kind?: string; private: boolean; privateFrom?: PageRef };
  you: { email: string; role: ShareRole; owner: boolean };
  owner: { email: string; name?: string; color?: string };
  ownerId: number;
  canManage: boolean;
  canInvite: boolean;
  people: SharePerson[];
  general: { audience: "invited" | "link"; role: "edit" | "view"; expiresAt: number | null; expired: boolean; inheritedFrom?: PageRef; canInherit: boolean; link?: string };
  editorsCanShare: { value: boolean; inheritedFrom?: PageRef };
  overrides: { page: PageRef; people: number; general: boolean }[];
  /** The page's own address on the sync server, for people it's shared with. */
  pageUrl: string;
  /** The roles this person may give others here, strongest first; empty when they can't invite. */
  grantable: ShareRole[];
};
export type SharedPage = { ownerId: number; ownerEmail: string; ownerName?: string; role: ShareRole; page: PageRef; url: string };

/** A page opened by its link: what it is, what this person may do, and the pages inside it that the link opens. url: its address in a browser. */
export type LinkedPage = { owner: { name: string; color: string }; page: LinkedRef; role: ShareRole; children: LinkedRef[]; url: string };
type LinkedRef = PageRef & Pick<Page, "kind">;

/** JSON routes. Also served: GET /api/events (SSE of AppEvent), GET /api/health, GET /plugins.css, GET /media/<path>, POST /mcp (Bearer key of a Connection). */
/** Where the app runs: this computer's library, or the hosted web app of a sync server and who is signed in to it. */
export type Runtime = { hosted: false } | { hosted: true; authenticated: boolean; email: string | null; registrationOpen: boolean; inviteRequired?: boolean; passwordResetEnabled: boolean };

// ---- browser capture ----

/** A browser paired with this backend for capture and saving; its token is stored only as a hash. */
export interface PairedBrowser { id: string; name: string; pairedAt: string; lastSeenAt?: string }

export interface Api {
  "GET /api/runtime": { out: Runtime };
  "GET /api/samples": { out: RenderedBookmark[] };
  /** A 6-digit code that pairs one browser, for ten minutes. */
  "POST /api/capture/code": { out: { code: string; expiresAt: string } };
  "GET /api/capture/browsers": { out: PairedBrowser[] };
  "DELETE /api/capture/browsers/:id": {};
  /** host:port of the listener for browsers on other computers; null turns it off. */
  "GET /api/capture/listen": { out: { listen: string | null } };
  "PUT /api/capture/listen": { in: { listen: string | null }; out: { listen: string | null } };
  "GET /api/device-sync": { out: DeviceSyncState };
  "POST /api/device-sync/connect": { in: { remote: string; email: string; password: string; register: boolean; name?: string; invite?: string }; out: DeviceSyncState };
  "POST /api/device-sync/disconnect": {};
  "POST /api/device-sync/sync": { out: DeviceSyncState };
  "GET /api/device-sync/account": { out: SyncAccount };
  /** The server signs every session out, so this device signs back in with the new password. */
  "POST /api/device-sync/password": { in: { password: string; newPassword: string } };
  /** Deletes the account and everything on the server, then signs this device out; the local library stays. */
  "DELETE /api/device-sync/account": { in: { password: string } };
  /** Works signed out: the server emails a reset link that opens its web app. */
  "POST /api/device-sync/password-reset": { in: { remote: string; email: string } };
  "POST /api/device-sync/billing/:id": { out: { url: string } };
  /** Asks a server about itself before signing in: its name and whether an account needs an invite. */
  "POST /api/device-sync/probe": { in: { remote: string }; out: SyncServerInfo & { remote: string } };
  "PATCH /api/device-sync/me": { in: { name?: string; color?: string }; out: SyncPerson };
  "GET /api/device-sync/devices": { out: SyncDevice[] };
  /** Pages people on the sync server shared with this account. Open one as the page `<owner.id>/<page>`. */
  "DELETE /api/device-sync/devices/:id": {};
  "GET /api/device-sync/people": { out: SyncPersonDetail[] };
  "PATCH /api/device-sync/people/:id": { in: { role: SyncRole } };
  "DELETE /api/device-sync/people/:id": {};
  "GET /api/device-sync/invites": { out: SyncInvite[] };
  "POST /api/device-sync/invites": { in: { maxUses?: number; days?: number }; out: SyncInvite };
  "DELETE /api/device-sync/invites/:id": {};
  "GET /api/device-sync/server": { out: SyncServerSettings };
  "PATCH /api/device-sync/server": { in: { name?: string; registration?: SyncRegistration }; out: SyncServerSettings };
  /** The name and colour others see on this person's caret: the sync account's, or this computer's own until one is set up. */
  "GET /api/me": { out: { id: string; name: string; color: string; email?: string; role?: SyncRole } };
  "PATCH /api/me": { in: { name?: string; color?: string }; out: { id: string; name: string; color: string; email?: string; role?: SyncRole } };
  "GET /api/hosting": { out: Hosting };
  /** Turns hosting on with the first account (this person, the server's admin), or off. */
  "PUT /api/hosting": { in: { enabled: true; name: string; email: string; password: string } | { enabled: false }; out: Hosting };
  "GET /api/device-sync/shares": { out: CollectionShare[] };
  "POST /api/device-sync/shares": { in: ShareInput; out: CollectionShare };
  "PATCH /api/device-sync/shares/:id": { in: ShareOptions; out: CollectionShare };
  "DELETE /api/device-sync/shares/:id": {};
  /**
   * The Share panel of a page; the routes under it change one part and answer the whole panel. owner is "me" for a page
   * of this library, or the owner's id for a page someone shared with this person.
   */
  "GET /api/device-sync/page-access/:owner/:id": { out: PageAccessPanel };
  "POST /api/device-sync/page-access/:owner/:id/invite": { in: { emails: string[]; role: ShareRole }; out: PageAccessPanel };
  /** role "remove" takes someone off this page; "inherit" lets the parent page's invite decide again. */
  "PATCH /api/device-sync/page-access/:owner/:id/members": { in: { email: string; role: ShareRole | "remove" | "inherit" }; out: PageAccessPanel };
  /** expires: "1d" | "7d" | "30d" from now, or "never"; inherit drops this page's own setting. */
  "PATCH /api/device-sync/page-access/:owner/:id/general": { in: { audience?: "invited" | "link"; role?: "edit" | "view"; expires?: string; inherit?: true }; out: PageAccessPanel };
  "POST /api/device-sync/page-access/:owner/:id/reset-link": { out: PageAccessPanel };
  "PATCH /api/device-sync/page-access/:owner/:id/settings": { in: { editorsCanShare: boolean | null }; out: PageAccessPanel };
  /** Clears what a subpage sets itself, so it follows this page again. */
  "POST /api/device-sync/page-access/:owner/:id/restore": { in: { page: string }; out: PageAccessPanel };
  /** Takes this person off a page someone shared with them (and the pages under it). */
  "POST /api/device-sync/page-access/:owner/:id/leave": {};
  /** The top page of each tree other people shared with this person. */
  "GET /api/device-sync/shared-pages": { out: SharedPage[] };
  /** A page by its link, signed in or not; the id is `<token>` or `<token>/<page>`. Its document is the page `link/<token>/<page>`. */
  "GET /api/links/:id": { out: LinkedPage };
  /** A bookmark that page shows, with what its readers see of it; owner is the link's `<token>[/<page>]`. */
  "GET /api/links/:owner/bookmarks/:id": { out: RenderedBookmark };
  /** loginUrl is absent for a plugin with nothing to sign in to (web). */
  /** canFetch: the plugin can read single posts (refresh, and Account.full). */
  "GET /api/plugins": { out: { id: string; name: string; loginUrl?: string; site?: string; canFetch: boolean; canRefreshPublic?: boolean; canSync?: boolean; canCapture?: boolean; captureFeeds?: Feed[]; canImport?: boolean; browser?: boolean; available?: boolean; full?: string[]; settings?: SettingField[]; values?: Settings }[] };
  /** Any plugin with a settings declaration: a platform, a search engine or a reranker. Keys left out stay; 400 for an unknown key, a wrong type or a value outside a select's options. Out: every value. */
  "PUT /api/plugins/:id/settings": { in: Settings; out: Settings };
  "GET /api/search": { out: SearchState };
  /** SearchIndex.set. */
  "PUT /api/search": { in: SearchSelection; out: SearchState };
  /** These two return at once; progress arrives as "search" events. */
  "POST /api/search/reindex": { in: { engine?: string } };
  "POST /api/search/cancel": { in: { engine: string } };
  /** SearchIndex.useModel and removeModel: return at once, progress arrives as "search" events. */
  "POST /api/search/models": { in: { id: string } };
  "DELETE /api/search/models": { in: { id: string } };
  /** Multipart file, optionally filed under an account. Unassigned files go to Links / Imported. */
  "POST /api/import": { out: { added: number; existing: number } };
  "GET /api/accounts": { out: (Account & { count: number })[] };
  /** Creates the account and opens its sign-in window. */
  /** profile: an existing account's, to reuse its sign-in; without it a new sign-in. */
  "POST /api/accounts": { in: { plugin: string; profile?: string }; out: Account };
  /** Removes the account with its profile, bookmarks and media. */
  "DELETE /api/accounts/:id": {};
  /** Each key is optional. media null clears the override; enabled false also stops a running sync. */
  /** label "" removes it. */
  "PATCH /api/accounts/:id": { in: { media?: MediaPolicy | null; enabled?: boolean; feedsOff?: string[]; full?: boolean; showBrowser?: boolean; label?: string }; out: Account };
  /** These three return at once; progress arrives as events. */
  "POST /api/accounts/:id/signin": {};
  "POST /api/accounts/:id/sync": { query: { mode?: "complete"; feed?: string } };
  "POST /api/accounts/:id/resume": {};
  /** Stops a running or queued sync (Sync.cancel); a no-op when there is none. */
  "POST /api/accounts/:id/cancel": {};
  /**
   * Newest saved first, or best match first when q is set (q searches the top 200 matches); sort orders either by a field, ties by id.
   * title sorts by the title, else the text. scope ("<plugin>" or "<plugin>/<collection>") and tag repeat: any scope, every tag;
   * notScope and notTag: none of them. authorHas: the author contains it, any case. posted and saved: "<from>..<to>", days
   * (UTC), both included, either may be left out. media repeats: an attachment of any of these types.
   * The X-Total-Count header holds the number of matches before offset and limit. html is the card view.
   */
  /** Untagged bookmarks with the existing tag that fits each best. */
  "GET /api/auto-tags": { out: { id: string; title: string; tag: string; score: number }[] };
  "POST /api/auto-tags": { in: { suggestions: { id: string; tag: string }[] }; out: { applied: number } };
  /** Ids that no longer exist are skipped; count is how many were changed. */
  "POST /api/bookmarks/bulk": { in: BulkEdit; out: { count: number } };
  "DELETE /api/bookmarks/:id": {};
  "GET /api/bookmarks": {
    query: {
      q?: string; status?: "inbox" | "archive"; plugin?: string; collection?: string; scope?: string | string[]; tag?: string | string[]; url?: string; author?: string;
      notScope?: string | string[]; notTag?: string | string[]; authorHas?: string; posted?: string; saved?: string; media?: Attachment["type"] | Attachment["type"][];
      sort?: BookmarkSort; dir?: "asc" | "desc"; offset?: number; limit?: number;
    };
    out: (RenderedBookmark & { moments?: Moment[] })[];
  };
  /** Distinct (plugin, author) pairs whose author contains q (any case), most saved first; limit defaults to 8, at most 50. avatar: their face, when a post has it. */
  "GET /api/creators": { query: { q?: string; limit?: number }; out: { plugin: string; author: string; count: number; avatar: string | null }[] };
  /** view is the view asked for, detail by default. */
  "GET /api/bookmarks/:id": { query: { view?: "card" | "detail" }; out: RenderedBookmark };
  /** note "" removes it. addTags and removeTags change the stored tags; tags replaces them. */
  "PATCH /api/bookmarks/:id": { in: { tags?: string[]; addTags?: string[]; removeTags?: string[]; note?: string; expectedNote?: string }; out: Bookmark };
  /** What the link would be saved as, read by plugin (one that claims it; the first by default); view is the detail view. claims: every platform plugin that takes the link, when more than one does. quick: from the public page only, no signed-in read. Stores nothing. */
  "POST /api/bookmarks/preview": { in: { url: string; plugin?: string; quick?: boolean }; out: RenderedBookmark & { needsAuthenticatedPreview?: boolean; claims?: { id: string; name: string; loginUrl?: string; site?: string }[] } };
  /** Saves a link (http/https) into Added and any collections given. An already saved link comes back with the new tags and collections merged in. */
  "POST /api/bookmarks": { in: { url: string; plugin?: string; tags?: string[]; note?: string; collections?: string[] }; out: Bookmark };
  /** Re-reads the post through its plugin's fetch, keeping tags, note, collections and savedAt; view is the detail view. 400: the plugin cannot; 409: signed out; 404: gone. */
  "POST /api/bookmarks/:id/refresh": { in: { replies?: boolean }; out: RenderedBookmark };
  /** Appends a quote (and its video time) citing the post to its note, a page, or a new page. */
  "POST /api/bookmarks/:id/clips": { in: { text: string; seconds?: number; destination: { kind: "bookmark" } | { kind: "page"; id: string } | { kind: "new"; title: string } }; out: { bookmark: Bookmark } | { page: Page } };
  "GET /api/bookmarks/:id/media/qualities": { query: { index: number }; out: number[] };
  /** Saves one attachment now, whatever the media switches say (play on demand); 502 { error } when it cannot be loaded. */
  "POST /api/bookmarks/:id/media": { in: { index: number; height?: number }; out: Attachment };
  /**
   * Multipart, one `file` field per file (at most 200 MB each; a sync server takes 100 MB and 20 files): each becomes a bookmark of
   * the files plugin in Added; the same bytes return the stored one. `tags` (comma separated or repeated) and `note` go on the new ones.
   */
  "POST /api/files": { out: Bookmark[] };
  "GET /api/facets": { out: Facets };
  /** A key left out stays as it is; null clears it. The tag need not be on any bookmark yet. */
  "PUT /api/tags/:name": { in: { color?: TagColor | null; icon?: string | null }; out: {} };
  "PATCH /api/tags/:id": { in: { name: string }; out: {} };
  "DELETE /api/tags/:name": {};
  /** A sync server downloads no media itself: every switch is off and maxMb 0. It has no PUT or DELETE. */
  "GET /api/media/policy": { out: MediaPolicy };
  "PUT /api/media/policy": { in: MediaPolicy; out: MediaPolicy };
  "GET /api/media/usage": { out: { total: number; accounts: Record<string, number> } };
  "DELETE /api/media": { query: { account?: string } };
  /** Locations in load order, then Git sources; a Git source not cloned yet is cloned first. */
  "GET /api/sources": { out: Source[] };
  /** An absolute path (a folder, or a .ts file named by its id) is added as a live location; a Git URL (https, ssh, scp-style or file) is cloned. */
  "POST /api/sources": { in: { location: string }; out: Source };
  /** A removed Git source's installed plugins stay. */
  "DELETE /api/sources": { in: { location: string } };
  "POST /api/sources/refresh": { out: Source[] };
  /** Copies a Git source's plugin into the personal folder; again on an installed one updates it. changed: the file was new or differed. */
  "POST /api/plugins/install": { in: { location: string; id: string }; out: { id: string; changed: boolean } };
  /** Only a plugin installed from a Git source and used by no account (409). */
  "DELETE /api/plugins/:id": {};
  /** Every page, parents before children, siblings by position. With q: pages whose title or text contains it, title matches first. With bookmark / page: pages that reference that bookmark / page id. */
  "GET /api/pages": { query: { q?: string; bookmark?: string; page?: string }; out: PageSummary[] };
  /** Nodes: every page that is not a folder; edges: each distinct [[page:…]] reference to another existing page. bookmarks: also referenced bookmarks. */
  "GET /api/pages/graph": { query: { bookmarks?: boolean }; out: PageGraph };
  "GET /api/pages/:id": { out: Page };
  /** Added last among its siblings. */
  "POST /api/pages": { in: { parentId?: string; kind?: "folder" | "database"; title?: string; icon?: string; markdown?: string; database?: Database }; out: Page };
  /** Each key optional. icon null clears it; parentId null moves it to the top level; 400 when the new parent is the page itself or under it, or markdown on a folder. */
  /** revision: refused (409) unless the page is still at it. */
  "PATCH /api/pages/:id": { in: { title?: string; icon?: string | null; markdown?: string; database?: Database; databaseRevision?: number; databaseMask?: string; parentId?: string | null; position?: number; private?: boolean; revision?: number }; out: Page };
  /** Removes the page and every page under it; ids lists all of them. */
  "DELETE /api/pages/:id": { out: { ids: string[] } };
  "GET /api/connections": { out: Connection[] };
  /** key is shown this once. */
  "POST /api/connections": { in: { name: string; grant: Grant }; out: { connection: Connection; key: string } };
  "PATCH /api/connections/:id": { in: { name?: string; grant?: Grant }; out: Connection };
  /** A new key; the old one stops working at once. */
  "POST /api/connections/:id/rotate": { out: { connection: Connection; key: string } };
  "DELETE /api/connections/:id": {};
  "POST /api/shutdown": {};
}
