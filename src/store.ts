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
db.run("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)");

type Doc = { doc: string };
type Count = { name: string; count: number };

/** v1 documents have no collections or tags. */
/** Accounts from before shared profiles live in a profile named after their id; ones from before switches are on. */
const toAccount = (r: Doc): Account => {
  const a = JSON.parse(r.doc);
  return { profile: a.id, enabled: true, ...a };
};
const toBookmark = (r: Doc): Bookmark => ({ collections: [], tags: [], ...JSON.parse(r.doc) });
const hasValue = (field: string) => `EXISTS (SELECT 1 FROM json_each(b.doc, '$.${field}') WHERE value = ?)`;
/** Takes a JSON array of [plugin, collection or null] pairs. */
const inScope = `EXISTS (SELECT 1 FROM json_each(?) s WHERE b.plugin = json_extract(s.value, '$[0]')
  AND (json_extract(s.value, '$[1]') IS NULL OR EXISTS (SELECT 1 FROM json_each(b.doc, '$.collections') c WHERE c.value = json_extract(s.value, '$[1]'))))`;

type BookmarkQuery = {
  accountId?: string; plugin?: string; collection?: string; tag?: string | string[]; url?: string; author?: string; ids?: string[]; sort?: BookmarkSort; dir?: "asc" | "desc"; partial?: boolean;
  /** "<plugin>" or "<plugin>/<collection>": a bookmark in any of them. */
  scope?: string[];
};

/** Each has an index ending in id, so a page in either direction reads only its rows. title is what a row shows: the title, else the text. */
const SORTS: Record<BookmarkSort, string> = {
  saved: "b.saved_at",
  posted: "coalesce(json_extract(b.doc, '$.createdAt'), b.saved_at)", // when it was posted, else when it was saved
  title: "coalesce(json_extract(b.doc, '$.title'), json_extract(b.doc, '$.text')) COLLATE NOCASE",
  author: "json_extract(b.doc, '$.author') COLLATE NOCASE",
};
for (const old of ["saved_at", "by_created"]) db.run(`DROP INDEX IF EXISTS bookmarks_${old}`); // replaced by bookmarks_by_saved and _by_posted
for (const [sort, expr] of Object.entries(SORTS)) db.run(`CREATE INDEX IF NOT EXISTS bookmarks_by_${sort} ON bookmarks (${expr.replaceAll("b.", "")}, id)`);

/** The FROM and WHERE clauses for a query, with their parameters. */
function filter(q: BookmarkQuery) {
  const where: string[] = [];
  const params: SQLQueryBindings[] = [];
  if (q.ids) params.push(JSON.stringify(q.ids));
  if (q.accountId) {
    where.push("b.account_id = ?");
    params.push(q.accountId);
  }
  if (q.plugin) {
    where.push("b.plugin = ?");
    params.push(q.plugin);
  }
  if (q.collection) {
    where.push(hasValue("collections"));
    params.push(q.collection);
  }
  if (q.scope?.length) {
    where.push(inScope);
    const pairs = q.scope.map((s) => {
      const [plugin, ...collection] = s.split("/"); // plugin ids have no "/"; collection names may
      return [plugin, collection.length ? collection.join("/") : null];
    });
    params.push(JSON.stringify(pairs));
  }
  for (const tag of [q.tag ?? []].flat().filter(Boolean)) { // every tag
    where.push(hasValue("tags"));
    params.push(tag);
  }
  if (q.url) {
    where.push("json_extract(b.doc, '$.url') = ?");
    params.push(q.url);
  }
  if (q.author) {
    where.push("json_extract(b.doc, '$.author') = ?");
    params.push(q.author);
  }
  if (q.partial) where.push("json_extract(b.doc, '$.partial')");
  const from = `FROM ${q.ids ? "json_each(?) j JOIN bookmarks b ON b.id = j.value" : "bookmarks b"} ${where.length ? `WHERE ${where.join(" AND ")}` : ""}`;
  return { from, params };
}

export const store = {
  accounts(): Account[] {
    return db.query<Doc, []>("SELECT doc FROM accounts ORDER BY id").all().map(toAccount);
  },

  /** Every account with how many bookmarks it has saved. */
  listAccounts(): (Account & { count: number })[] {
    return db
      .query<Doc & { count: number }, []>("SELECT a.doc, count(b.id) AS count FROM accounts a LEFT JOIN bookmarks b ON b.account_id = a.id GROUP BY a.id ORDER BY a.id")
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

  deleteAccount(id: string): void {
    db.transaction(() => {
      db.query("DELETE FROM bookmarks WHERE account_id = ?").run(id);
      db.query("DELETE FROM accounts WHERE id = ?").run(id);
    })();
    emit({ type: "account.deleted", id });
  },

  has(bookmarkId: string): boolean {
    return db.query("SELECT 1 FROM bookmarks WHERE id = ?").get(bookmarkId) !== null;
  },

  bookmark(id: string): Bookmark | undefined {
    const row = db.query<Doc, [string]>("SELECT doc FROM bookmarks WHERE id = ?").get(id);
    return row ? toBookmark(row) : undefined;
  },

  saveBookmark(b: Bookmark): void {
    db.query("INSERT OR REPLACE INTO bookmarks (id, account_id, plugin, saved_at, doc) VALUES (?, ?, ?, ?, ?)")
      .run(b.id, b.accountId, b.plugin, b.savedAt, JSON.stringify(b));
    emit({ type: "bookmark", id: b.id, accountId: b.accountId });
  },

  /** Newest posted first, or by sort with ties by id. With ids: exactly those, in the given order unless sort is set. */
  bookmarks(q: BookmarkQuery & { limit?: number; offset?: number } = {}): Bookmark[] {
    const { from, params } = filter(q);
    const dir = q.dir === "asc" ? "ASC" : "DESC";
    const order = q.ids && !q.sort ? "j.key" : `${SORTS[q.sort ?? "posted"]} ${dir}, b.id ${dir}`;
    const sql = `SELECT b.doc ${from} ORDER BY ${order} LIMIT ? OFFSET ?`;
    return db.query<Doc, SQLQueryBindings[]>(sql).all(...params, q.limit ?? -1, q.offset ?? 0).map(toBookmark); // LIMIT -1 means no limit
  },

  /** Distinct (plugin, author) pairs whose author contains q, most saved first. */
  creators(q = "", limit = 8): { plugin: string; author: string; count: number }[] {
    return db
      .query<{ plugin: string; author: string; count: number }, [string, number]>(`SELECT plugin, json_extract(doc, '$.author') AS author, count(*) AS count
        FROM bookmarks WHERE author <> '' AND author LIKE ? ESCAPE '\\' GROUP BY plugin, author ORDER BY count DESC, author LIMIT ?`)
      .all(`%${q.replace(/[\\%_]/g, "\\$&")}%`, limit);
  },

  /** How many bookmarks() would return without limit and offset. */
  count(q: BookmarkQuery = {}): number {
    const { from, params } = filter(q);
    return db.query<{ n: number }, SQLQueryBindings[]>(`SELECT count(*) AS n ${from}`).get(...params)!.n;
  },

  /** Counts for the sidebar. Plugin names are filled in by the server. */
  facets(): { plugins: { id: string; count: number; collections: Count[] }[]; tags: Count[] } {
    const collections = db
      .query<Count & { plugin: string }, []>(`SELECT b.plugin, c.value AS name, count(DISTINCT b.id) AS count
        FROM bookmarks b, json_each(b.doc, '$.collections') c GROUP BY b.plugin, c.value ORDER BY count DESC, name`)
      .all();
    const plugins = db
      .query<{ id: string; count: number }, []>("SELECT plugin AS id, count(*) AS count FROM bookmarks GROUP BY plugin ORDER BY plugin")
      .all()
      .map((p) => ({ ...p, collections: collections.filter((c) => c.plugin === p.id).map(({ name, count }) => ({ name, count })) }));
    const tags = db
      .query<Count, []>(`SELECT t.value AS name, count(DISTINCT b.id) AS count
        FROM bookmarks b, json_each(b.doc, '$.tags') t GROUP BY t.value ORDER BY count DESC, name`)
      .all();
    return { plugins, tags };
  },

  setting<T>(key: string, fallback: T): T {
    const row = db.query<{ value: string }, [string]>("SELECT value FROM settings WHERE key = ?").get(key);
    return row ? JSON.parse(row.value) : fallback;
  },

  setSetting(key: string, value: unknown): void {
    db.query("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(key, JSON.stringify(value));
  },
};
