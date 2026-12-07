import { Database, type SQLQueryBindings } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import type { Account, AppEvent, Bookmark } from "./contracts";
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
const db = new Database(paths.db, { create: true });
db.run("PRAGMA journal_mode = WAL");
db.run("CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, doc TEXT NOT NULL)");
db.run(`CREATE TABLE IF NOT EXISTS bookmarks (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL, plugin TEXT NOT NULL, saved_at TEXT NOT NULL, doc TEXT NOT NULL)`);
db.run("CREATE INDEX IF NOT EXISTS bookmarks_saved_at ON bookmarks (saved_at DESC)");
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

export const store = {
  accounts(): Account[] {
    return db.query<Doc, []>("SELECT doc FROM accounts ORDER BY id").all().map(toAccount);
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

  /** Newest savedAt first. With ids: exactly those, in the given order. */
  bookmarks(
    q: { accountId?: string; plugin?: string; collection?: string; tag?: string; ids?: string[]; limit?: number; offset?: number } = {},
  ): Bookmark[] {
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
    if (q.tag) {
      where.push(hasValue("tags"));
      params.push(q.tag);
    }
    params.push(q.limit ?? -1, q.offset ?? 0); // LIMIT -1 means no limit
    const sql = `SELECT b.doc FROM ${q.ids ? "json_each(?) j JOIN bookmarks b ON b.id = j.value" : "bookmarks b"}
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY ${q.ids ? "j.key" : "b.saved_at DESC, b.id"} LIMIT ? OFFSET ?`;
    return db.query<Doc, SQLQueryBindings[]>(sql).all(...params).map(toBookmark);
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
