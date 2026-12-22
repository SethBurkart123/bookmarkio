import { Database, type SQLQueryBindings } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import type { Account, AppEvent, Bookmark, BookmarkSort } from "./contracts";
import { HOME, paths } from "./paths";

const listeners = new Set<(e: AppEvent) => void>();

export function emit(e: AppEvent): void {
  // The write is already committed, so a broken listener must not look like a failed write.
  for (const listener of listeners) {
    try {
      listener(e);
    } catch (err) {
      console.error("event listener failed", err);
    }
  }
}

export function subscribe(listener: (e: AppEvent) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

mkdirSync(HOME, { recursive: true });
export const db = new Database(paths.db, { create: true });
db.run("PRAGMA journal_mode = WAL");
db.run("CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, doc TEXT NOT NULL)");
db.run(`CREATE TABLE IF NOT EXISTS bookmarks (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL, plugin TEXT NOT NULL, saved_at TEXT NOT NULL, doc TEXT NOT NULL)`);
db.run("CREATE INDEX IF NOT EXISTS tagged_bookmarks ON bookmarks(json_extract(doc, '$.tags'), id) WHERE json_array_length(doc, '$.tags') > 0");
db.run("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");

db.run("CREATE TABLE IF NOT EXISTS smart_views (id TEXT PRIMARY KEY, name TEXT NOT NULL, query TEXT NOT NULL)");
db.run("CREATE TABLE IF NOT EXISTS custom_collections (id TEXT PRIMARY KEY, name TEXT NOT NULL)");
db.run("CREATE TABLE IF NOT EXISTS pending_tag_deletions (name TEXT PRIMARY KEY)");
db.run("CREATE TABLE IF NOT EXISTS deleted_bookmarks (id TEXT PRIMARY KEY, wire TEXT NOT NULL, deleted_at INTEGER NOT NULL)");
db.run("CREATE INDEX IF NOT EXISTS deleted_bookmarks_by_wire ON deleted_bookmarks(wire)");
db.run("CREATE INDEX IF NOT EXISTS deleted_by_wire ON deleted_bookmarks(wire)");

// A bookmark can be filed by several accounts. The empty collection preserves unfiled legacy rows.
db.transaction(() => {
  if (db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='memberships'").get()) return;
  db.run(`CREATE TABLE memberships (bookmark TEXT NOT NULL REFERENCES bookmarks(id) ON DELETE CASCADE,
    account TEXT NOT NULL, plugin TEXT NOT NULL, collection TEXT NOT NULL, folder TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(bookmark, account, collection, folder))`);
  db.run(`INSERT OR IGNORE INTO memberships(bookmark, account, plugin, collection)
    SELECT b.id, b.account_id, b.plugin, coalesce(c.value, '') FROM bookmarks b LEFT JOIN json_each(b.doc, '$.collections') c`);
  db.run("CREATE INDEX memberships_by_source ON memberships(plugin, collection, bookmark)");
  db.run("CREATE INDEX memberships_by_account ON memberships(account, bookmark)");
}).immediate();
db.run("CREATE INDEX IF NOT EXISTS memberships_by_plugin ON memberships(plugin, bookmark)");
db.run("PRAGMA foreign_keys = ON");
db.run("CREATE INDEX IF NOT EXISTS bookmarks_external ON bookmarks(plugin, json_extract(doc, '$.externalId'))");

type Filing = { account: string; plugin: string; collection: string; folder?: string[] };
const fileUnder = (id: string, f: Filing) => db.query("INSERT OR IGNORE INTO memberships VALUES (?, ?, ?, ?, ?)")
  .run(id, f.account, f.plugin, f.collection, f.folder ? JSON.stringify(f.folder) : "");

type Doc = { doc: string };
type Count = { name: string; count: number };
type FacetCounts = { plugins: { id: string; count: number; collections: Count[] }[]; tags: Count[] };
let cachedFacets: FacetCounts | undefined;
subscribe(event => {
  if (event.type === "bookmark" || event.type === "account.deleted") cachedFacets = undefined;
});

/** v1 documents have no collections or tags. */
/** Accounts from before shared profiles live in a profile named after their id; ones from before switches are on. */
const toAccount = (r: Doc): Account => {
  const a = JSON.parse(r.doc);
  return { profile: a.id, enabled: true, ...a };
};
const toBookmark = (r: Doc): Bookmark => ({ collections: [], tags: [], ...JSON.parse(r.doc) });
const hasValue = (field: string) => `EXISTS (SELECT 1 FROM json_each(b.doc, '$.${field}') WHERE value = ?)`;
/** Every platform's collection of the posts whose video is saved here; read from the attachments, never stored. */
const DOWNLOADED = "Downloaded";
const video = (also = "") => `EXISTS (SELECT 1 FROM json_each(b.doc, '$.attachments') a WHERE json_extract(a.value, '$.type') = 'video'${also})`;
const hasVideo = video();
const downloaded = video(" AND json_extract(a.value, '$.path') IS NOT NULL");
/** Takes a JSON array of [plugin, collection or null] pairs. */
const inScope = `EXISTS (SELECT 1 FROM memberships m, json_each(?) s
  WHERE m.bookmark = b.id AND m.plugin = json_extract(s.value, '$[0]')
  AND (json_extract(s.value, '$[1]') IS NULL OR m.collection = json_extract(s.value, '$[1]') OR
    (json_extract(s.value, '$[1]') = '${DOWNLOADED}' AND m.plugin = b.plugin AND ${downloaded})))`;

type BookmarkQuery = {
  status?: "inbox" | "archive";
  untagged?: boolean; containsAll?: string[]; containsAny?: string[]; excludeAny?: string[];
  ownerId?: string; // the content owner, for media and signed-in reads
  accountId?: string; plugin?: string; collection?: string; tag?: string | string[]; url?: string; author?: string; ids?: string[]; sort?: BookmarkSort; dir?: "asc" | "desc"; partial?: boolean;
  /** "<plugin>" or "<plugin>/<collection>": a bookmark in any of them. */
  scope?: string[];
  notScope?: string[]; notTag?: string[]; authorHas?: string;
  /** "<from>..<to>": days, both included, either may be left out. */
  posted?: string; saved?: string;
  media?: string[]; // an attachment of any of these types
};
/** A LIKE pattern for text anywhere, with the wildcards taken literally. */
const containing = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

/** Each has an index ending in id, so a page in either direction reads only its rows. title is what a row shows: the title, else the text. */
const SORTS: Record<BookmarkSort, string> = {
  saved: "b.saved_at",
  posted: "coalesce(json_extract(b.doc, '$.createdAt'), b.saved_at)", // when it was posted, else when it was saved
  title: "coalesce(json_extract(b.doc, '$.title'), json_extract(b.doc, '$.text')) COLLATE NOCASE",
  author: "json_extract(b.doc, '$.author') COLLATE NOCASE",
};
for (const old of ["saved_at", "by_created"]) db.run(`DROP INDEX IF EXISTS bookmarks_${old}`); // replaced by bookmarks_by_saved and _by_posted
for (const [sort, expr] of Object.entries(SORTS)) db.run(`CREATE INDEX IF NOT EXISTS bookmarks_by_${sort} ON bookmarks (${expr.replaceAll("b.", "")}, id)`);
// YouTube posts saved before their video was an attachment gain it, so every one downloads on click (the default policy leaves videos off).
db.run(`UPDATE bookmarks AS b SET doc = json_insert(doc, '$.attachments[#]', json_object('type', 'video', 'url', json_extract(doc, '$.url')))
  WHERE plugin = 'youtube' AND json_extract(doc, '$.meta.unavailable') IS NOT 1 AND NOT ${hasVideo}`);

/** The FROM and WHERE clauses for a query, with their parameters. */
function filter(q: BookmarkQuery) {
  const where: string[] = [];
  const params: SQLQueryBindings[] = [];
  if (q.ids) params.push(JSON.stringify(q.ids));
  if (q.status) {
    where.push("coalesce(json_extract(b.doc, '$.archived'),0) = ?");
    params.push(Number(q.status === "archive"));
  }
  if (q.ownerId) {
    where.push("b.account_id = ?");
    params.push(q.ownerId);
  }
  const membership = ["m.bookmark = b.id"];
  for (const [field, value] of [["account", q.accountId], ["plugin", q.plugin], ["collection", q.collection]] as const) {
    if (!value) continue;
    if (field === "collection" && value === DOWNLOADED) {
      membership.push("m.plugin = b.plugin", downloaded);
      continue;
    }
    membership.push(`m.${field} = ?`);
    params.push(value);
  }
  if (membership.length > 1) where.push(`EXISTS (SELECT 1 FROM memberships m WHERE ${membership.join(" AND ")})`);
  for (const [scopes, not] of [[q.scope, ""], [q.notScope, "NOT "]] as const) {
    if (!scopes?.length) continue;
    const pairs = scopes.map((s): [string, string | null] => {
      const [plugin, ...collection] = s.split("/"); // plugin ids have no "/"; collection names may
      return [plugin!, collection.length ? collection.join("/") : null];
    });
    const [plugin, collection] = pairs[0]!;
    if (pairs.length === 1 && collection !== DOWNLOADED) {
      const byCollection = collection !== null;
      where.push(`${not}EXISTS (SELECT 1 FROM memberships m WHERE m.bookmark = b.id AND m.plugin = ?${byCollection ? " AND m.collection = ?" : ""})`);
      params.push(plugin);
      if (byCollection) params.push(collection);
    } else {
      where.push(not + inScope);
      params.push(JSON.stringify(pairs));
    }
  }
  for (const [tags, not] of [[q.tag, ""], [q.notTag, "NOT "]] as const) {
    for (const tag of [tags ?? []].flat().filter(Boolean)) { // every tag, or none of them
      where.push(not + hasValue("tags"));
      params.push(tag);
    }
  }
  if (q.untagged) where.push("coalesce(json_array_length(b.doc, '$.tags'), 0) = 0"); // an old bookmark may have no tags field at all
  for (const [terms, mode] of [[q.containsAll, "all"], [q.containsAny, "any"], [q.excludeAny, "none"]] as const) {
    if (!terms?.length) continue;
    const fields = "concat_ws(char(10), json_extract(b.doc, '$.author'), json_extract(b.doc, '$.title'), json_extract(b.doc, '$.text'))";
    const matches = terms.map(() => `${fields} LIKE ? ESCAPE '\\'`).join(mode === "all" ? " AND " : " OR ");
    where.push(`${mode === "none" ? "NOT " : ""}(${matches})`);
    params.push(...terms.map(containing));
  }
  if (q.url) {
    where.push("json_extract(b.doc, '$.url') = ?");
    params.push(q.url);
  }
  if (q.author) {
    where.push("json_extract(b.doc, '$.author') = ?");
    params.push(q.author);
  }
  if (q.authorHas) {
    where.push("json_extract(b.doc, '$.author') LIKE ? ESCAPE '\\'");
    params.push(containing(q.authorHas));
  }
  for (const key of ["posted", "saved"] as const) {
    const [from, to] = q[key]?.split("..") ?? [];
    if (from) {
      where.push(`${SORTS[key]} >= ?`);
      params.push(from);
    }
    if (to) {
      where.push(`${SORTS[key]} < date(?, '+1 day')`);
      params.push(to);
    }
  }
  if (q.media?.length) {
    where.push("EXISTS (SELECT 1 FROM json_each(b.doc, '$.attachments') a WHERE json_extract(a.value, '$.type') IN (SELECT value FROM json_each(?)))");
    params.push(JSON.stringify(q.media));
  }
  if (q.partial) where.push("json_extract(b.doc, '$.partial')");
  const from = `FROM ${q.ids ? "json_each(?) j JOIN bookmarks b ON b.id = j.value" : "bookmarks b"} ${where.length ? `WHERE ${where.join(" AND ")}` : ""}`;
  return { from, params };
}

export const store = {
  markTagDeleted(name: string) {
    db.query("INSERT OR IGNORE INTO pending_tag_deletions VALUES (?)").run(name);
  },

  deleted(plugin: string, externalId: string) {
    return !!db.query("SELECT 1 FROM deleted_bookmarks WHERE wire=?").get("bookmark:" + JSON.stringify([plugin, externalId]));
  },

  deleteBookmark(b: Bookmark) {
    db.query("INSERT OR REPLACE INTO deleted_bookmarks VALUES (?,?,?)").run(b.id, "bookmark:" + JSON.stringify([b.plugin, b.externalId]), Date.now());
    db.query("DELETE FROM bookmarks WHERE id=?").run(b.id);
  },

  accounts(): Account[] {
    return db.query<Doc, []>("SELECT doc FROM accounts ORDER BY id").all().map(toAccount);
  },

  /** Every account with how many bookmarks it has saved. */
  listAccounts(): (Account & { count: number })[] {
    return db
      .query<Doc & { count: number }, []>("SELECT a.doc, (SELECT count(DISTINCT m.bookmark) FROM memberships m WHERE m.account = a.id) AS count FROM accounts a ORDER BY a.id")
      .all()
      .map((r) => ({ ...toAccount(r), count: r.count }));
  },

  account(id: string): Account | undefined {
    const row = db.query<Doc, [string]>("SELECT doc FROM accounts WHERE id = ?").get(id);
    return row ? toAccount(row) : undefined;
  },

  saveAccount(a: Account): void {
    db.query("INSERT OR REPLACE INTO accounts (id, doc) VALUES (?, ?)").run(a.id, JSON.stringify(a));
    emit({ type: "account", account: a });
  },

  updateAccount(id: string, patch: Partial<Account>): Account {
    const current = store.account(id);
    if (!current) throw new Error(`Unknown account: ${id}`);
    const next: Account = { ...current, ...patch, id };
    for (const key of Object.keys(next) as (keyof Account)[]) if (next[key] === undefined) delete next[key];
    store.saveAccount(next);
    return next;
  },

  deleteAccount(id: string): Bookmark[] {
    const removed = db.transaction(() => {
      const affected = store.bookmarks({ accountId: id });
      db.query("DELETE FROM memberships WHERE account = ?").run(id);
      const removed: Bookmark[] = [];
      for (const b of affected) {
        if (db.query("DELETE FROM bookmarks WHERE id = ? AND NOT EXISTS (SELECT 1 FROM memberships WHERE bookmark = ?)").run(b.id, b.id).changes)
          removed.push(b);
        else if (b.accountId === id)
          db.query("UPDATE bookmarks SET doc = json_set(doc, '$.collections', json('[]')) WHERE id = ?").run(b.id);
      }
      db.query("DELETE FROM accounts WHERE id = ?").run(id);
      return removed;
    })();
    emit({ type: "account.deleted", id });
    return removed;
  },

  has(bookmarkId: string): boolean {
    return db.query("SELECT 1 FROM bookmarks WHERE id = ?").get(bookmarkId) !== null;
  },

  /** A post by its id here, or by its name on every device, bookmark:["<plugin>","<external id>"], as pages' documents have it. */
  bookmark(id: string): Bookmark | undefined {
    const name = id.match(/^bookmark:\["([^"\\]+)",("(?:[^"\\]|\\.)*")\]$/);
    const row = db.query<Doc, [string]>("SELECT doc FROM bookmarks WHERE id = ?").get(id);
    return row ? toBookmark(row) : name ? this.claimed(name[1]!, JSON.parse(name[2]!)) : undefined;
  },

  claimed(plugin: string, externalId: string): Bookmark | undefined {
    const row = db.query<Doc, [string, string]>("SELECT doc FROM bookmarks WHERE plugin = ? AND json_extract(doc, '$.externalId') = ? ORDER BY id LIMIT 1").get(plugin, externalId);
    return row ? toBookmark(row) : undefined;
  },

  memberships(id: string) {
    return db.query<{ account: string; plugin: string; collection: string; folder: string }, [string]>(
      "SELECT account, plugin, collection, folder FROM memberships WHERE bookmark = ? ORDER BY account, collection, folder"
    ).all(id).map(m => ({ ...m, folder: m.folder ? JSON.parse(m.folder) as string[] : [] }));
  },

  fileBookmark(b: Bookmark, filing: Filing): void {
    if (fileUnder(b.id, filing).changes) emit({ type: "bookmark", id: b.id, accountId: filing.account });
  },

  saveBookmark(b: Bookmark, filing?: Filing): void {
    db.transaction(() => {
      const before = store.bookmark(b.id);
      if (!before) db.query("DELETE FROM deleted_bookmarks WHERE wire=?").run("bookmark:" + JSON.stringify([b.plugin, b.externalId]));
      db.query(`INSERT INTO bookmarks (id, account_id, plugin, saved_at, doc) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET doc = excluded.doc, saved_at = excluded.saved_at`)
        .run(b.id, b.accountId, b.plugin, b.savedAt, JSON.stringify(b));
      if (filing) fileUnder(b.id, filing);
      if (before ? JSON.stringify(before.collections) !== JSON.stringify(b.collections) : !filing) {
        db.query("DELETE FROM memberships WHERE bookmark = ? AND account = ? AND folder = ''").run(b.id, b.accountId);
        for (const collection of b.collections?.length ? b.collections : [""])
          fileUnder(b.id, { account: b.accountId, plugin: b.plugin, collection });
      }
    })();
    emit({ type: "bookmark", id: b.id, accountId: b.accountId });
  },

  /** The default feed order, from the posted index without loading bookmark documents. */
  bookmarkIds(): string[] {
    return db.query<{ id: string }, []>(`SELECT b.id FROM bookmarks b ORDER BY ${SORTS.posted} DESC, b.id DESC`).all().map(b => b.id);
  },

  /** Newest posted first, or by sort with ties by id. With ids: exactly those, in the given order unless sort is set. */
  bookmarks(q: BookmarkQuery & { limit?: number; offset?: number } = {}): Bookmark[] {
    const { from, params } = filter(q);
    const dir = q.dir === "asc" ? "ASC" : "DESC";
    const order = q.ids && !q.sort ? "j.key" : `${SORTS[q.sort ?? "posted"]} ${dir}, b.id ${dir}`;
    const sql = `SELECT b.doc ${from} ORDER BY ${order} LIMIT ? OFFSET ?`;
    return db.query<Doc, SQLQueryBindings[]>(sql).all(...params, q.limit ?? -1, q.offset ?? 0).map(toBookmark); // LIMIT -1 means no limit
  },

  /** Distinct (plugin, author) pairs whose author contains q, most saved first, with a face from creator.avatar or legacy meta fields. */
  creators(q = "", limit = 8): { plugin: string; author: string; count: number; avatar: string | null }[] {
    return db
      .query<{ plugin: string; author: string; count: number; avatar: string | null }, [string, number]>(`SELECT plugin, json_extract(doc, '$.author') AS author, count(*) AS count,
        max(coalesce(json_extract(doc, '$.creator.avatar'), json_extract(doc, '$.meta.author.avatar'), json_extract(doc, '$.meta.avatar'), json_extract(doc, '$.meta.channelAvatar'), json_extract(doc, '$.meta.authorAvatar'))) AS avatar
        FROM bookmarks WHERE author <> '' AND author LIKE ? ESCAPE '\\' GROUP BY plugin, author ORDER BY count DESC, author LIMIT ?`)
      .all(containing(q), limit);
  },

  /** How many bookmarks() would return without limit and offset. */
  count(q: BookmarkQuery = {}): number {
    const { from, params } = filter(q);
    return db.query<{ n: number }, SQLQueryBindings[]>(`SELECT count(*) AS n ${from}`).get(...params)!.n;
  },

  /** Counts for the sidebar. Plugin names are filled in by the server. */
  facets(): FacetCounts {
    if (cachedFacets) return cachedFacets;
    const collections = db
      .query<Count & { plugin: string }, []>(`SELECT * FROM (SELECT plugin, collection AS name, count(DISTINCT bookmark) AS count
        FROM memberships WHERE collection <> '' GROUP BY plugin, collection
        UNION ALL SELECT b.plugin, '${DOWNLOADED}', sum(${downloaded}) FROM bookmarks b WHERE ${hasVideo} AND EXISTS (SELECT 1 FROM memberships m WHERE m.bookmark=b.id AND m.plugin=b.plugin) GROUP BY b.plugin)
        ORDER BY name = '${DOWNLOADED}' DESC, count DESC, name`) // Downloaded leads, even at 0, wherever a platform has videos
      .all();
    const plugins = db
      .query<{ id: string; count: number }, []>("SELECT plugin AS id, count(DISTINCT bookmark) AS count FROM memberships GROUP BY plugin ORDER BY plugin")
      .all()
      .map((p) => ({ ...p, collections: collections.filter((c) => c.plugin === p.id).map(({ name, count }) => ({ name, count })) }));
    return cachedFacets = { plugins, tags: store.tagCounts() };
  },

  tagCounts(): Count[] {
    return cachedFacets?.tags ?? db.query<Count, []>(`SELECT t.value AS name, count(DISTINCT b.id) AS count
      FROM bookmarks b, json_each(json_extract(b.doc, '$.tags')) t
      WHERE json_array_length(b.doc, '$.tags') > 0 GROUP BY t.value ORDER BY count DESC, name`).all();
  },

  setting<T>(key: string, fallback: T): T {
    const row = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(key);
    return row ? JSON.parse(row.value) : fallback;
  },

  setSetting(key: string, value: unknown): void {
    db.query("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(key, JSON.stringify(value));
  },

  deleteSetting(key: string): void {
    db.query("DELETE FROM settings WHERE key = ?").run(key);
  },
};
