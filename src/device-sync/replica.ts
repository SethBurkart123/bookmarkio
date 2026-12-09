import { textDocument, editText } from "../../sync-server/text";
import type { Database } from "bun:sqlite";
import type { Attachment, Bookmark, Page, TagStyle } from "../contracts";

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
const pageFields = ["parentId", "kind", "title", "icon", "markdown", "position", "createdAt", "updatedAt", "private"];
const pick = (doc: Fields, fields: string[]) => Object.fromEntries(fields.filter((k) => doc[k] != null).map((k) => [k, doc[k]]));
const bookmarkIdentity = (row: string) => `'bookmark:' || json_array(${row}plugin,json_extract(${row}doc,'$.externalId'))`;
const identity = ({ entity, id }: Key) => JSON.stringify([entity, id]);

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
        CREATE INDEX IF NOT EXISTS replica_pending ON replica_fields(pending,stamp);`);

      for (const [table, entity, column] of [
        ["smart_views", "view", "id"],
        ["custom_collections", "collection", "id"],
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
        db.exec(`INSERT OR IGNORE INTO replica_dirty SELECT 'view',id,0 FROM smart_views v
          WHERE NOT EXISTS (SELECT 1 FROM replica_shadow s WHERE s.entity='view' AND s.id=v.id);
          INSERT OR IGNORE INTO replica_dirty SELECT 'collection',id,0 FROM custom_collections c
          WHERE NOT EXISTS (SELECT 1 FROM replica_shadow s WHERE s.entity='collection' AND s.id=c.id)`);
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
      INSERT OR IGNORE INTO replica_dirty SELECT 'view',id,1 FROM smart_views;
      INSERT OR IGNORE INTO replica_dirty SELECT 'collection',id,1 FROM custom_collections;
      INSERT OR IGNORE INTO replica_dirty SELECT 'page', id,1 FROM pages;
      INSERT OR IGNORE INTO replica_dirty VALUES ('tag','',1);`);
  }

  reset() {
    this.db
      .transaction(() => {
        this.db.exec(
          "DELETE FROM replica_fields; DELETE FROM replica_shadow; DELETE FROM replica_dirty; UPDATE replica_state SET cursor=0",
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

  private references(text: string, outbound: boolean) {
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

  private project(entity: Entity, id: string, tagStyles?: Record<string, TagStyle>): Fields {
    if (entity === "view") {
      const row = this.db.query<{name: string; query: string}, [string]>("SELECT name,query FROM smart_views WHERE id=?").get(id);
      return row ? { $alive: true, ...row } : {};
    }
    if (entity === "collection") {
      const row = this.db.query<{ name: string }, [string]>("SELECT name FROM custom_collections WHERE id=?").get(id);
      return row ? { $alive: true, name: row.name } : {};
    }
    if (entity === "tag") {
      const styles = tagStyles ?? this.styles();
      return Object.hasOwn(styles, id) ? { $alive: true, ...pick(styles[id]!, ["color", "icon"]) } : {};
    }
    const doc = this.document(entity === "page" ? "pages" : "bookmarks", id);
    if (!doc) return {};
    if (entity === "page") return { $alive: true, ...pick(doc, pageFields), markdown: this.references(String(doc.markdown ?? ""), true) };
    const b = doc as unknown as Bookmark;
    const fields: Fields = {
      $alive: true,
      ...pick(doc, bookmarkFields),
      sourceId: id,
      ...(b.note ? { note: this.references(b.note, true) } : {}),
      meta: displayMetadata(b.meta ?? {}),
      attachments: b.attachments ?? [],
    };
    for (const collection of b.customCollections ?? []) fields["custom:" + collection] = true;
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
    if (!dirty.length) return 0;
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
        const value = JSON.stringify(now[field] ?? (field === "$alive" ? false : null));
        if (value === JSON.stringify(before[field] ?? null)) continue;
        if (field === "markdown" || field === "note") {
          const doc = textDocument(this.fields(entity, key), field);
          const next = String(now[field] ?? "");
          if (!old && !doc.getText("body").length) doc.clientID = Bun.hash.murmur32v3(JSON.stringify([entity, key, field, next]));
          write.run(entity, key, field + ":" + device, JSON.stringify(editText(doc, next)), stamp);
          doc.destroy();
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
    this.db.query("UPDATE replica_state SET clock=?").run(time);
    return dirty.length;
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
        for (const c of sent) ack.run(c.entity, c.id, c.field, c.stamp);
        const merge = this.db.query(`INSERT INTO replica_fields VALUES (?,?,?,?,?,0) ON CONFLICT(entity,id,field)
        DO UPDATE SET value=excluded.value,stamp=excluded.stamp,pending=0 WHERE excluded.stamp>replica_fields.stamp`);
        let clock = 0;
        for (const c of received) {
          clock = Math.max(clock, Number(c.stamp.split("-")[0]));
          if (merge.run(c.entity, c.id, c.field, JSON.stringify(c.value), c.stamp).changes) touched.set(identity(c), c);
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
    if (entity === "view") {
      if (!f.$alive) return !!this.db.query("DELETE FROM smart_views WHERE id=?").run(id).changes;
      if (typeof f.name !== "string" || typeof f.query !== "string") return false;
      this.db.query("INSERT OR REPLACE INTO smart_views VALUES (?,?,?)").run(id, f.name, f.query);
      return true;
    }
    if (entity === "tag") {
      const styles = new Map(Object.entries(this.styles()));
      if (f.$alive) styles.set(id, pick(f, ["color", "icon"]));
      else styles.delete(id);
      this.db.query("INSERT OR REPLACE INTO settings VALUES ('tags',?)").run(JSON.stringify(Object.fromEntries(styles)));
      return true;
    }
    if (entity === "collection") {
      if (!f.$alive) {
        // Another device may have filed a bookmark here while the collection was being deleted.
        this.db.query(`UPDATE bookmarks SET doc=json_remove(doc, '$.customCollections[' ||
          (SELECT key FROM json_each(doc,'$.customCollections') WHERE value=?) || ']')
          WHERE EXISTS (SELECT 1 FROM json_each(doc,'$.customCollections') WHERE value=?)`).run(id, id);
        return !!this.db.query("DELETE FROM custom_collections WHERE id=?").run(id).changes;
      }
      if (typeof f.name !== "string") return false;
      this.db.query("INSERT OR REPLACE INTO custom_collections VALUES (?,?)").run(id, f.name);
      return true;
    }
    if (entity === "bookmark" && !f.$alive) {
      const row = this.db.query<{ stamp: string }, [string]>("SELECT stamp FROM replica_fields WHERE entity='bookmark' AND id=? AND field='$alive'").get(wire)!;
      this.db.query("INSERT OR REPLACE INTO deleted_bookmarks VALUES (?,?,?)").run(id, wire, Number(row.stamp.slice(0, 16)));
    }
    const table = entity === "page" ? "pages" : "bookmarks";
    if (!f.$alive) return !!this.db.query(`DELETE FROM ${table} WHERE id=?`).run(id).changes;
    if (entity === "page") {
      if (
        typeof f.markdown !== "string" ||
        typeof f.createdAt !== "string" ||
        typeof f.updatedAt !== "string" ||
        typeof f.position !== "number" ||
        typeof f.title !== "string"
      )
        return false;
      const old = this.document("pages", id) as unknown as Page | undefined;
      this.db
        .query("INSERT OR REPLACE INTO pages VALUES (?,?)")
        .run(id, JSON.stringify({ id, ...pick(f, pageFields), revision: (old?.revision ?? 0) + 1 }));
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
    const deletedCollection = this.db.query("SELECT 1 FROM replica_fields WHERE entity='collection' AND id=? AND field='$alive' AND value='false'");
    const customCollections = names("custom:").filter(collection => !deletedCollection.get(collection));
    const b = { ...old, ...scalar, id, customCollections, attachments, meta, tags: names("tag:"), collections: names("collection:") } as Bookmark;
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
