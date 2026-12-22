import { textDocument, editText } from "../../sync-server/text";
import type { Database } from "bun:sqlite";
import type { Attachment, Bookmark, Database as PageDatabase, Page, TagStyle } from "../contracts";
import { isDatabase } from "../../sync-server/page-model";
import { rebase } from "../database";

export type Entity = "bookmark" | "page" | "tag" | "collection" | "view";
export type Change = { entity: Entity; id: string; field: string; value: unknown; stamp: string };
type Key = Pick<Change, "entity" | "id">;
type Fields = Record<string, unknown>;
const bookmarkFields = [
  "accountId",
  "plugin",
  "externalId",
  "url",
  "text",
  "title",
  "author",
  "createdAt",
  "savedAt",
  "note",
  "partial",
  "transcript",
  "article",
  "pdf",
  "archived",
];
const pageFields = ["parentId", "kind", "title", "icon", "markdown", "database", "position", "createdAt", "updatedAt", "private"];
const pick = (doc: Fields, fields: string[]) => Object.fromEntries(fields.filter((k) => doc[k] != null).map((k) => [k, doc[k]]));
const bookmarkIdentity = (row: string) => `'bookmark:' || json_array(${row}plugin,json_extract(${row}doc,'$.externalId'))`;
const identity = ({ entity, id }: Key) => JSON.stringify([entity, id]);

/**
 * A database travels whole, so the relay keeps whichever copy has the later stamp. Two devices that change one offline would
 * otherwise lose one side's edit: each copy on the wire names the edits it holds (their stamps, the latest last), and a device
 * that receives a copy without its own latest edit merges its edits into it and sends the result on.
 */
type WireDatabase = PageDatabase & { edits?: string[] };
const EDITS = 200;
const plain = (db: WireDatabase): PageDatabase => {
  const { edits: _, ...rest } = db;
  return rest;
};

// Plugin documents are open-ended. Only named presentation fields travel between devices.
const displayKeys = new Set(
  `kind name type bytes title text description url id createdAt author authorUrl authorId
  avatar handle verified quoted counts likes replies moreReplies reposts views bookmarks quotes boosts favourites media
  entities language replyingTo card image parent parents thread threadIndex inThread repostedBy start end href
  index width height caption poster duration durationSeconds durationText count plays comments score
  channel channelId channelUrl channelHandle channelAvatar subscribersText viewCount viewCountText likeCount liked
  publishedText autoCaptions isShort isLive unavailable playlistPosition siteName favicon screenshotPending
  subreddit subredditIcon avatarUrl postType markdown bodyHtml upvoteRatio commentCount awardCount flair background color nsfw
  spoiler locked archived removed deleted link domain embedUrl parentPost permalink poll options totalVotes
  endsAt runs warning sensitive voters closed votes tag tags repo stars forks issues license
  topics pushedAt readme number state labels files code artist album genre year owner show listeners
  authors journal doi abstract categories subjects seller developers publishers genres platforms num alt
  date licenses downloads version keywords dependencies homepage repository package summary
  photo attachment attachmentIndex videoAttachment preview src expanded display accepted activity answers aspect blocks body kids content discussion lead
  category citations comment coordinates cover disambiguation discount durationMs extract focus host installs
  instance lang lat library logo lon metacritic minutes monthly paid paragraphs points post price project
  publication pulls question rating ratings reactions recent recommendations released runtimes site stage
  story subtitle task reply top updatedAt user venue was words`.split(/\s+/),
);
function displayMetadata(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(displayMetadata);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => displayKeys.has(key))
        .map(([key, v]) => [key, displayMetadata(v)]),
    );
  return value;
}

/** SQLite triggers remember changed rows even when a write bypasses the app or the network is down. */
export class Replica {
  constructor(
    private db: Database,
    private changed?: (entity: Entity, id: string) => void,
    /** When the server keeps pages as live documents, their text syncs as documents and not as change-log fields. */
    private documents?: { active(): boolean; has(page: string): boolean },
  ) {
    db.transaction(() => {
      db.exec(`CREATE TABLE IF NOT EXISTS replica_state (device TEXT, clock INTEGER, cursor INTEGER);
        CREATE TABLE IF NOT EXISTS replica_dirty (entity TEXT, id TEXT, baseline INTEGER, PRIMARY KEY(entity,id));
        CREATE TABLE IF NOT EXISTS replica_ids (local TEXT PRIMARY KEY, wire TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS replica_ids_wire ON replica_ids(wire);
        CREATE TRIGGER IF NOT EXISTS replica_bookmark_identity AFTER INSERT ON bookmarks BEGIN
          INSERT INTO replica_ids VALUES (NEW.id,${bookmarkIdentity("NEW.")}) ON CONFLICT(local) DO NOTHING; END;
        CREATE TABLE IF NOT EXISTS replica_shadow (entity TEXT,id TEXT,doc TEXT, PRIMARY KEY(entity,id));
        CREATE TABLE IF NOT EXISTS replica_fields (entity TEXT,id TEXT,field TEXT,value TEXT,stamp TEXT,pending INTEGER,
          PRIMARY KEY(entity,id,field));
        CREATE INDEX IF NOT EXISTS replica_pending ON replica_fields(pending,stamp);
        CREATE TABLE IF NOT EXISTS replica_database_base (id TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS replica_database_edits (id TEXT, stamp TEXT, value TEXT NOT NULL, PRIMARY KEY(id,stamp));`);

      for (const [table, entity, column] of [
        ["bookmarks", "bookmark", "id"],
        ["memberships", "bookmark", "bookmark"],
        ["pages", "page", "id"],
        ["settings", "tag", "key"],
      ]) {
        for (const op of ["INSERT", "UPDATE", "DELETE"]) {
          const row = op === "DELETE" ? "OLD" : "NEW";
          const isTags = table === "settings";
          db.exec(`CREATE TRIGGER IF NOT EXISTS replica_${table}_${op} AFTER ${op} ON ${table}
            ${isTags ? `WHEN ${row}.key='tags'` : ""} BEGIN
            INSERT INTO replica_dirty VALUES ('${entity}',${isTags ? "''" : row + "." + column},0) ON CONFLICT(entity,id) DO UPDATE SET baseline=0; END`);
        }
      }
      if (db.query("SELECT device FROM replica_state").get()) {
        for (const table of ["smart_views", "custom_collections"]) {
          for (const op of ["INSERT", "UPDATE", "DELETE"]) db.exec(`DROP TRIGGER IF EXISTS replica_${table}_${op}`);
        }
        db.exec(`DELETE FROM replica_dirty WHERE entity IN ('view','collection');
          UPDATE replica_fields SET pending=0 WHERE pending=1 AND (entity IN ('view','collection') OR (entity='bookmark' AND field GLOB 'custom:*'))`);
        return;
      }
      db.query("INSERT INTO replica_state VALUES (?,0,0)").run(crypto.randomUUID());
      this.backfill();
    }).immediate();
  }

  private backfill() {
    this.db.exec(`INSERT OR IGNORE INTO replica_ids SELECT id,${bookmarkIdentity("")} FROM bookmarks;
      INSERT OR IGNORE INTO replica_dirty SELECT 'bookmark', id,1 FROM bookmarks;
      INSERT OR IGNORE INTO replica_ids SELECT id,wire FROM deleted_bookmarks;
      INSERT OR IGNORE INTO replica_fields SELECT 'bookmark',wire,'$alive','false',printf('%016d',deleted_at)||'-'||device,1 FROM deleted_bookmarks,replica_state;
      INSERT OR IGNORE INTO replica_dirty SELECT 'page', id,1 FROM pages;
      INSERT OR IGNORE INTO replica_dirty VALUES ('tag','',1);`);
  }

  reset() {
    this.db
      .transaction(() => {
        this.db.exec(
          "DELETE FROM replica_fields; DELETE FROM replica_shadow; DELETE FROM replica_dirty; DELETE FROM replica_database_base; DELETE FROM replica_database_edits; UPDATE replica_state SET cursor=0",
        );
        this.backfill();
      })
      .immediate();
  }

  get cursor() {
    return this.db.query<{ cursor: number }, []>("SELECT cursor FROM replica_state").get()!.cursor;
  }

  private styles(): Record<string, TagStyle> {
    return JSON.parse(this.db.query<{ value: string }, []>("SELECT value FROM settings WHERE key='tags'").get()?.value ?? "{}");
  }

  private document(table: "bookmarks" | "pages", id: string): Fields | undefined {
    const row = this.db.query<{ doc: string }, [string]>(`SELECT doc FROM ${table} WHERE id=?`).get(id);
    return (row && JSON.parse(row.doc)) || undefined;
  }

  private wireId(id: string) {
    return this.db.query<{ wire: string }, [string]>("SELECT wire FROM replica_ids WHERE local=?").get(id)?.wire ?? id;
  }

  private localId(wire: string, reserve = false) {
    const known = this.db.query<{ local: string }, [string]>("SELECT local FROM replica_ids WHERE wire=? ORDER BY local LIMIT 1").get(wire);
    if (known) return known.local;
    if (!reserve) return wire;
    const origin = this.db
      .query<{ id: string }, [string]>(
        "SELECT json_extract(value,'$') id FROM replica_fields WHERE entity='bookmark' AND id=? AND field='sourceId'",
      )
      .get(wire)?.id;
    const id = origin && !this.db.query("SELECT 1 FROM replica_ids WHERE local=?").get(origin) ? origin : wire;
    this.db.query("INSERT OR IGNORE INTO replica_ids VALUES (?,?)").run(id, wire);
    return id;
  }

  /** A page's text as this device last exchanged it, when it has, naming posts as the wire does. */
  syncedText(id: string): string | undefined {
    const row = this.db.query<{ doc: string }, [string]>("SELECT doc FROM replica_shadow WHERE entity='page' AND id=?").get(id);
    const markdown = row ? (JSON.parse(row.doc) as Fields).markdown : undefined;
    return typeof markdown === "string" ? markdown : undefined;
  }

  /** The text with each post it mentions named as the wire knows it (outbound), or as this device does. */
  references(text: string, outbound: boolean) {
    return text.replace(/(\[\[bookmark:)([^\]|]+)(?=\||\]\])/g, (all, prefix, token: string) => {
      let id;
      try {
        id = decodeURIComponent(token);
      } catch {
        return all;
      }
      const translated = outbound ? this.wireId(id) : id.startsWith("bookmark:[") ? this.localId(id, true) : id;
      return id === translated ? all : prefix + translated.replace(/[\s\]%|]/g, encodeURIComponent);
    });
  }

  /** A database names bookmarks by id (added by hand, taken out, and as the keys of their values): each as the wire knows it, or as this device does. */
  private databaseIds(db: PageDatabase, outbound: boolean): PageDatabase {
    const one = (id: string) => (outbound ? this.wireId(id) : id.startsWith("bookmark:[") ? this.localId(id, true) : id);
    const key = (k: string) => (k.startsWith("bookmark:") ? "bookmark:" + one(k.slice("bookmark:".length)) : k);
    return {
      ...db,
      items: (db.items ?? []).map(one),
      ...(db.removed && { removed: db.removed.map(one) }),
      values: Object.fromEntries(Object.entries(db.values ?? {}).map(([k, v]) => [key(k), v])),
    };
  }

  private project(entity: Entity, id: string, tagStyles?: Record<string, TagStyle>): Fields {
    if (entity === "tag") {
      const styles = tagStyles ?? this.styles();
      return Object.hasOwn(styles, id) ? { $alive: true, ...pick(styles[id]!, ["color", "icon"]) } : {};
    }
    const doc = this.document(entity === "page" ? "pages" : "bookmarks", id);
    if (!doc) return {};
    if (entity === "page")
      return {
        $alive: true,
        ...pick(doc, pageFields),
        markdown: this.references(String(doc.markdown ?? ""), true),
        ...(doc.database ? { database: this.databaseIds(doc.database as PageDatabase, true) } : {}),
      };
    const b = doc as unknown as Bookmark;
    const fields: Fields = {
      $alive: true,
      ...pick(doc, bookmarkFields),
      sourceId: id,
      ...(b.note ? { note: this.references(b.note, true) } : {}),
      meta: displayMetadata(b.meta ?? {}),
      attachments: b.attachments ?? [],
    };
    for (const tag of b.tags ?? []) fields["tag:" + tag] = true;
    for (const name of b.collections ?? []) fields["collection:" + name] = true;
    const filings = this.db
      .query<{ account: string; plugin: string; collection: string; folder: string }, [string]>(
        "SELECT account,plugin,collection,folder FROM memberships WHERE bookmark=?",
      )
      .all(id);
    for (const m of filings)
      fields["filing:" + JSON.stringify([m.account, m.plugin, m.collection, m.folder ? JSON.parse(m.folder) : []])] = true;
    return fields;
  }

  private snapshot(entity: Entity, id: string, fields: Fields) {
    this.db.query("INSERT OR REPLACE INTO replica_shadow VALUES (?,?,?)").run(entity, id, JSON.stringify(fields));
  }

  private capture(keys?: Key[]) {
    type Dirty = Key & { baseline: number };
    const dirty = keys
      ? this.db
          .query<Dirty, [string]>(
            `SELECT * FROM replica_dirty WHERE (entity,id) IN
      (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?))`,
          )
          .all(JSON.stringify(keys.map(({ entity, id }) => [entity, entity === "tag" ? "" : id])))
      : this.db.query<Dirty, []>("SELECT * FROM replica_dirty LIMIT 64").all();
    const deletions = this.db.query<{ name: string }, []>(`SELECT name FROM pending_tag_deletions d WHERE NOT EXISTS (
      SELECT 1 FROM replica_fields f WHERE f.entity='tag' AND f.id=d.name AND f.field='$alive' AND f.value='false' AND f.pending=1)`).all();
    if (!dirty.length && !deletions.length) return 0;
    const { device, clock } = this.db.query<{ device: string; clock: number }, []>("SELECT device,clock FROM replica_state").get()!;
    const time = Math.max(Date.now(), clock + 1);
    const write = this.db.query("INSERT OR REPLACE INTO replica_fields VALUES (?,?,?,?,?,1)");
    const capture = (entity: Entity, id: string, baseline: number, tagStyles?: Record<string, TagStyle>) => {
      const stamp = String(baseline ? 0 : time).padStart(16, "0") + "-" + device;
      const old = this.db
        .query<{ doc: string }, [Entity, string]>("SELECT doc FROM replica_shadow WHERE entity=? AND id=?")
        .get(entity, id);
      const before: Fields = JSON.parse(old?.doc ?? "{}");
      const now = this.project(entity, id, tagStyles);
      const key = entity === "bookmark" ? this.wireId(id) : id;
      if (!old && !now.$alive && entity !== "tag") write.run(entity, key, "$alive", "false", stamp);
      for (const field of new Set([...Object.keys(now), ...Object.keys(before)])) {
        if (entity === "bookmark" && field.startsWith("custom:")) continue;
        if (entity === "tag" && field === "$alive" && this.db.query("SELECT 1 FROM pending_tag_deletions WHERE name=?").get(id)) continue;
        const value = JSON.stringify(now[field] ?? (field === "$alive" ? false : null));
        if (value === JSON.stringify(before[field] ?? null)) continue;
        // A page with a document here syncs its text as that document; one never opened here still sends text the old way.
        if (field === "markdown" && entity === "page" && this.documents?.active() && this.documents.has(id)) continue;
        if (field === "markdown" || field === "note") {
          const doc = textDocument(this.fields(entity, key), field);
          const next = String(now[field] ?? "");
          if (!old && !doc.getText("body").length) doc.clientID = Bun.hash.murmur32v3(JSON.stringify([entity, key, field, next]));
          write.run(entity, key, field + ":" + device, JSON.stringify(editText(doc, next)), stamp);
          doc.destroy();
        } else if (entity === "page" && field === "database" && now.database) {
          // This edit joins the list of edits the copy it changed held; that copy is what the edit was made on, until a copy
          // with it comes back.
          const held = this.fields(entity, key).database as WireDatabase | undefined;
          if (!this.base(key)) this.setBase(key, (before.database ?? now.database) as PageDatabase);
          this.ownEdit(key, stamp, now.database as PageDatabase);
          write.run(entity, key, field, JSON.stringify({ ...(now.database as PageDatabase), edits: [...(held?.edits ?? []), stamp].slice(-EDITS) }), stamp);
        } else write.run(entity, key, field, value, stamp);
      }
      this.snapshot(entity, id, now);
    };
    for (const { entity, id, baseline } of dirty) {
      if (entity !== "tag") capture(entity, id, baseline);
      else {
        const previous = this.db.query<{ id: string }, []>("SELECT id FROM replica_shadow WHERE entity='tag'").all();
        const styles = this.styles();
        for (const name of new Set([...previous.map((r) => r.id), ...Object.keys(styles)])) capture("tag", name, baseline, styles);
      }
      this.db.query("DELETE FROM replica_dirty WHERE entity=? AND id=?").run(entity, id);
    }
    for (const { name } of deletions) write.run("tag", name, "$alive", "false", String(time).padStart(16, "0") + "-" + device);
    this.db.query("UPDATE replica_state SET clock=?").run(time);
    return dirty.length + deletions.length;
  }

  captureBatch() {
    return this.db.transaction(() => this.capture()).immediate();
  }

  outbound(limit = 200): Change[] {
    return this.db
      .transaction(() => {
        this.capture();
        return this.db
          .query<Change & { value: string }, [number]>(
            "SELECT entity,id,field,value,stamp FROM replica_fields WHERE pending=1 ORDER BY stamp,entity,id,field LIMIT ?",
          )
          .all(limit)
          .map((c) => ({ ...c, value: JSON.parse(c.value) }));
      })
      .immediate();
  }

  pendingFields() {
    return this.db.query<{ n: number }, []>("SELECT count(*) n FROM replica_fields WHERE pending=1").get()!.n;
  }

  pending() {
    return this.db
      .transaction(() => {
        this.capture();
        return this.db
          .query<{ n: number }, []>("SELECT (SELECT count(*) FROM replica_fields WHERE pending=1)+(SELECT count(*) FROM replica_dirty) n")
          .get()!.n;
      })
      .immediate();
  }

  apply(sent: Change[], received: Change[], cursor: number) {
    const materialized = this.db
      .transaction(() => {
        this.capture([...received, ...sent].map(({ entity, id }) => ({ entity, id: entity === "bookmark" ? this.localId(id) : id }))); // Includes edits made while the request was in flight.
        const touched = new Map<string, Key>();
        const ack = this.db.query("UPDATE replica_fields SET pending=0 WHERE entity=? AND id=? AND field=? AND stamp=?");
        for (const c of sent) {
          if (!ack.run(c.entity, c.id, c.field, c.stamp).changes || c.entity !== "tag" || c.field !== "$alive" || c.value !== false) continue;
          if (this.db.query("DELETE FROM pending_tag_deletions WHERE name=?").run(c.id).changes && Object.hasOwn(this.styles(), c.id)) {
            // A tag recreated offline must be published after the relay revokes its old share.
            this.db.query("DELETE FROM replica_shadow WHERE entity='tag' AND id=?").run(c.id);
            this.db.run("INSERT OR REPLACE INTO replica_dirty VALUES ('tag','',0)");
            this.capture([{entity: "tag", id: c.id}]);
          }
        }
        const merge = this.db.query(`INSERT INTO replica_fields VALUES (?,?,?,?,?,0) ON CONFLICT(entity,id,field)
        DO UPDATE SET value=excluded.value,stamp=excluded.stamp,pending=0 WHERE excluded.stamp>replica_fields.stamp`);
        let clock = 0;
        for (const c of received) {
          if (c.entity === "view" || c.entity === "collection" || (c.entity === "bookmark" && c.field.startsWith("custom:"))) continue;
          clock = Math.max(clock, Number(c.stamp.split("-")[0]));
          if (c.entity === "page" && c.field === "database") {
            const merged = this.mergeDatabase(c, clock);
            if (merged) {
              clock = Math.max(clock, merged);
              touched.set(identity(c), c);
              continue;
            }
          }
          if (merge.run(c.entity, c.id, c.field, JSON.stringify(c.value), c.stamp).changes) {
            touched.set(identity(c), c);
            if (c.entity === "page" && c.field === "database" && isDatabase(c.value)) this.setBase(c.id, plain(c.value as WireDatabase));
          }
        }
        const changes: Key[] = [];
        for (const { entity, id } of touched.values()) {
          const f = this.fields(entity, id);
          const local = entity === "bookmark" ? this.localId(id, typeof f.sourceId === "string") : id;
          if (this.materialize(entity, local, f, id)) changes.push({ entity, id: local });
          this.snapshot(entity, local, this.project(entity, local));
          this.db.query("DELETE FROM replica_dirty WHERE entity=? AND id=?").run(entity, entity === "tag" ? "" : local);
        }
        this.db.query("UPDATE replica_state SET clock=max(clock,?),cursor=max(cursor,?)").run(clock, cursor);
        return changes;
      })
      .immediate();
    for (const { entity, id } of materialized) this.changed?.(entity, id);
  }

  private base(id: string): PageDatabase | undefined {
    const row = this.db.query<{ value: string }, [string]>("SELECT value FROM replica_database_base WHERE id=?").get(id);
    return row ? JSON.parse(row.value) : undefined;
  }

  /** The copy that this device's edits since were made on: the last copy it took from another device (its own edits are
   * kept apart, until a copy that holds them comes back). */
  private setBase(id: string, db: PageDatabase) {
    this.db.query("INSERT OR REPLACE INTO replica_database_base VALUES (?,?)").run(id, JSON.stringify(db));
    this.db.query("DELETE FROM replica_database_edits WHERE id=?").run(id);
  }

  /** The database as one of this device's own edits left it, so a copy that holds that edit but not later ones merges from there. */
  private ownEdit(id: string, stamp: string, db: PageDatabase) {
    this.db.query("INSERT OR REPLACE INTO replica_database_edits VALUES (?,?,?)").run(id, stamp, JSON.stringify(db));
    this.db.query("DELETE FROM replica_database_edits WHERE id=? AND stamp NOT IN (SELECT stamp FROM replica_database_edits WHERE id=? ORDER BY stamp DESC LIMIT 50)").run(id, id);
  }

  /** Another device's copy of a database that would replace this one's but lacks its latest edit: this device's edits since the
   * copy they were made on, applied to the incoming copy, saved as a new edit to send. Returns the new edit's time, or nothing
   * when the incoming copy simply replaces this one. */
  private mergeDatabase(c: Change, clock: number): number | undefined {
    const row = this.db
      .query<{ value: string; stamp: string }, [string]>("SELECT value,stamp FROM replica_fields WHERE entity='page' AND id=? AND field='database'")
      .get(c.id);
    if (!row || c.stamp <= row.stamp || !isDatabase(c.value)) return;
    const mine = JSON.parse(row.value) as WireDatabase | null;
    const theirs = c.value as WireDatabase;
    const latest = mine?.edits?.at(-1);
    if (!mine || !isDatabase(mine) || !latest || theirs.edits?.includes(latest)) return;
    // Merge from the latest of this device's edits that the incoming copy holds, else from the copy they were all made on.
    const held = new Set(theirs.edits ?? []);
    const own = this.db
      .query<{ stamp: string; value: string }, [string]>("SELECT stamp,value FROM replica_database_edits WHERE id=? ORDER BY stamp DESC")
      .all(c.id)
      .find((e) => held.has(e.stamp));
    const base = own ? (JSON.parse(own.value) as PageDatabase) : this.base(c.id);
    if (!base) return;
    const ours = plain(mine);
    if (JSON.stringify(ours) === JSON.stringify(base)) return; // nothing of this device's to keep
    const { device } = this.db.query<{ device: string }, []>("SELECT device FROM replica_state").get()!;
    const time = Math.max(Date.now(), clock + 1, Number(c.stamp.split("-")[0]) + 1);
    const stamp = String(time).padStart(16, "0") + "-" + device;
    const edits = [...new Set([...(theirs.edits ?? []), ...(mine.edits ?? []), stamp])].slice(-EDITS);
    const merged = rebase(base, ours, plain(theirs));
    this.db.query("INSERT OR REPLACE INTO replica_fields VALUES ('page',?,'database',?,?,1)").run(c.id, JSON.stringify({ ...merged, edits }), stamp);
    this.setBase(c.id, plain(theirs));
    this.ownEdit(c.id, stamp, merged);
    return time;
  }

  private fields(entity: Entity, id: string): Fields {
    const rows = this.db
      .query<{ field: string; value: string }, [Entity, string]>(
        "SELECT field,value FROM replica_fields WHERE entity=? AND id=? ORDER BY field",
      )
      .all(entity, id);
    return Object.fromEntries(rows.filter((r) => r.value !== "null").map((r) => [r.field, JSON.parse(r.value)]));
  }

  private materialize(entity: Entity, id: string, f: Fields, wire: string) {
    const name = entity === "page" ? "markdown" : "note";
    if (Object.keys(f).some((k) => k.startsWith(name + ":"))) {
      const doc = textDocument(f, name);
      f[name] = this.references(doc.getText("body").toString(), false);
      doc.destroy();
    }
    if (f.$alive === undefined) return false;
    if (entity === "tag") {
      const styles = new Map(Object.entries(this.styles()));
      if (f.$alive) styles.set(id, pick(f, ["color", "icon"]));
      else styles.delete(id);
      this.db.query("INSERT OR REPLACE INTO settings VALUES ('tags',?)").run(JSON.stringify(Object.fromEntries(styles)));
      return true;
    }
    if (entity === "bookmark" && !f.$alive) {
      const row = this.db.query<{ stamp: string }, [string]>("SELECT stamp FROM replica_fields WHERE entity='bookmark' AND id=? AND field='$alive'").get(wire)!;
      this.db.query("INSERT OR REPLACE INTO deleted_bookmarks VALUES (?,?,?)").run(id, wire, Number(row.stamp.slice(0, 16)));
    }
    const table = entity === "page" ? "pages" : "bookmarks";
    if (!f.$alive) return !!this.db.query(`DELETE FROM ${table} WHERE id=?`).run(id).changes;
    if (entity === "page") {
      // A page with a document here keeps the document's text: the server's copy of it can trail a live edit.
      const local = this.documents?.active() && this.documents.has(id) ? (this.document("pages", id) as unknown as Page | undefined) : undefined;
      if (local) f.markdown = local.markdown;
      if (
        typeof f.markdown !== "string" ||
        typeof f.createdAt !== "string" ||
        typeof f.updatedAt !== "string" ||
        typeof f.position !== "number" ||
        typeof f.title !== "string"
      )
        return false;
      const old = this.document("pages", id) as unknown as Page | undefined;
      // A database that isn't one (from an older or broken device) is left out rather than stopping everything after it.
      const incoming = isDatabase(f.database) ? this.databaseIds(plain(f.database as WireDatabase), false) : undefined;
      // Another device's database is a new copy: a save here made on the old one must read it first.
      const changed = JSON.stringify(incoming) !== JSON.stringify(old?.database);
      const database = incoming ? { database: incoming, databaseRevision: (old?.databaseRevision ?? 0) + (changed ? 1 : 0) } : {};
      // The page's own revision guards its title and document; a change to the database alone leaves it, as a save here does.
      const text = (p?: Page) => p && JSON.stringify([p.title, p.markdown, p.icon ?? null, p.parentId ?? null, p.position, p.kind ?? null, p.private ?? null]);
      const { database: _raw, ...picked } = pick(f, pageFields);
      const next = { id, ...picked, ...database } as unknown as Page;
      const revision = old && text(old) === text(next) ? (old.revision ?? 0) : (old?.revision ?? 0) + 1;
      this.db.query("INSERT OR REPLACE INTO pages VALUES (?,?)").run(id, JSON.stringify({ ...next, revision }));
      return true;
    }
    if (!["sourceId", "accountId", "plugin", "externalId", "savedAt", "url", "text"].every((k) => typeof f[k] === "string")) return false;
    const old = this.document("bookmarks", id) as unknown as Bookmark | undefined;
    const scalar = pick(f, bookmarkFields);
    if (old) scalar.accountId = old.accountId;
    const names = (prefix: string) =>
      Object.keys(f)
        .filter((k) => k.startsWith(prefix) && f[k] === true)
        .map((k) => k.slice(prefix.length));
    const attachments = (f.attachments ?? []) as Attachment[];
    const localMeta = Object.entries(old?.meta ?? {}).filter(([key]) => !displayKeys.has(key));
    const meta = { ...Object.fromEntries(localMeta), ...(f.meta as Fields) };
    this.db.query("DELETE FROM deleted_bookmarks WHERE wire=?").run(wire);
    const b = { ...old, ...scalar, id, attachments, meta, tags: names("tag:"), collections: names("collection:") } as Bookmark;
    for (const k of bookmarkFields) if (!(k in scalar)) delete (b as unknown as Fields)[k];
    this.db
      .query(
        `INSERT INTO bookmarks VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET account_id=excluded.account_id,
      plugin=excluded.plugin,saved_at=excluded.saved_at,doc=excluded.doc`,
      )
      .run(id, b.accountId, b.plugin, b.savedAt, JSON.stringify(b));
    this.db.query("DELETE FROM memberships WHERE bookmark=?").run(id);
    for (const filing of names("filing:")) {
      const [account, plugin, collection, folder] = JSON.parse(filing);
      this.db
        .query("INSERT OR IGNORE INTO memberships VALUES (?,?,?,?,?)")
        .run(id, account, plugin, collection, folder.length ? JSON.stringify(folder) : "");
    }
    return true;
  }
}
