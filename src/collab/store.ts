import type { Database } from "bun:sqlite";
import * as Y from "yjs";

/**
 * Yjs documents in SQLite: a compacted state plus the updates since, appended as they arrive so a crash loses
 * nothing. Loading applies both; every COMPACT_AFTER updates (or on close) they fold back into the state.
 */
const COMPACT_AFTER = 200;

export class DocStore {
  private pending = new Map<string, number>();
  constructor(private db: Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS collab_docs (key TEXT PRIMARY KEY, state BLOB NOT NULL, updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS collab_updates (seq INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, data BLOB NOT NULL);
      CREATE INDEX IF NOT EXISTS collab_updates_key ON collab_updates(key, seq);`);
  }

  has(key: string) {
    return !!this.db.query("SELECT 1 FROM collab_docs WHERE key=?").get(key);
  }

  load(key: string): Y.Doc | undefined {
    const row = this.db.query<{ state: Uint8Array }, [string]>("SELECT state FROM collab_docs WHERE key=?").get(key);
    if (!row) return;
    const doc = new Y.Doc({ gc: true });
    const updates = this.db.query<{ data: Uint8Array }, [string]>("SELECT data FROM collab_updates WHERE key=? ORDER BY seq").all(key);
    doc.transact(() => {
      Y.applyUpdate(doc, row.state);
      for (const u of updates) Y.applyUpdate(doc, u.data);
    });
    this.pending.set(key, updates.length);
    return doc;
  }

  /** Writes the whole state, as the first state of a new document or a compaction. */
  save(key: string, doc: Y.Doc) {
    this.db.transaction(() => {
      this.db.query("INSERT OR REPLACE INTO collab_docs VALUES (?,?,?)").run(key, Y.encodeStateAsUpdate(doc), Date.now());
      this.db.query("DELETE FROM collab_updates WHERE key=?").run(key);
    }).immediate();
    this.pending.set(key, 0);
  }

  append(key: string, update: Uint8Array, doc: Y.Doc) {
    if (!this.has(key)) return this.save(key, doc);
    this.db.query("INSERT INTO collab_updates (key,data) VALUES (?,?)").run(key, update);
    this.db.query("UPDATE collab_docs SET updated=? WHERE key=?").run(Date.now(), key);
    const n = (this.pending.get(key) ?? 0) + 1;
    this.pending.set(key, n);
    if (n >= COMPACT_AFTER) this.save(key, doc);
  }

  compact(key: string, doc: Y.Doc) {
    if (this.pending.get(key)) this.save(key, doc);
  }

  delete(key: string) {
    this.db.transaction(() => {
      this.db.query("DELETE FROM collab_docs WHERE key=?").run(key);
      this.db.query("DELETE FROM collab_updates WHERE key=?").run(key);
    })();
    this.pending.delete(key);
  }

  /** Every key starting with prefix, for erasing an account. */
  deletePrefix(prefix: string) {
    this.db.transaction(() => {
      this.db.query("DELETE FROM collab_docs WHERE substr(key,1,?)=?").run(prefix.length, prefix);
      this.db.query("DELETE FROM collab_updates WHERE substr(key,1,?)=?").run(prefix.length, prefix);
    })();
  }
}

export const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
export const fromBase64 = (text: unknown) => {
  if (typeof text !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw new Error("Expected base64");
  return new Uint8Array(Buffer.from(text, "base64"));
};
