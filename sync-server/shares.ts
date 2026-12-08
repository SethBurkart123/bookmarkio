import type { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { WriteError } from "./writes";
import { projectShare, type ShareTarget } from "./public-data";

type Kind = ShareTarget["kind"];
type Row = { id: string; owner: number; kind: Kind; plugin: string; collection: string; targetId: string;
  title: string; description: string; slug: string; includeNotes: number };
type Body = Record<string, unknown>;
export function shareTarget(row: Pick<Row,"kind"|"plugin"|"collection"|"targetId">): ShareTarget {
  return row.kind === "source" ? { kind: row.kind, plugin: row.plugin, collection: row.collection } : { kind: row.kind, id: row.targetId };
}

function field(value: unknown, key: string, max: number) {
  if (typeof value !== "string" || value.length > max || value.includes("\0")) throw new WriteError(400, "Invalid " + key);
  return value.trim();
}

function options(body: Body, prior?: Row) {
  const title = field(body.title ?? prior?.title ?? "", "title", 256);
  const description = field(body.description ?? prior?.description ?? "", "description", 2048);
  const slug = field(body.slug ?? prior?.slug ?? "", "slug", 80).toLowerCase();
  if (slug && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new WriteError(400, "Use letters, numbers and hyphens in the slug");
  const includeNotes = body.includeNotes ?? Boolean(prior?.includeNotes);
  if (typeof includeNotes !== "boolean") throw new WriteError(400, "Invalid includeNotes");
  return { title, description, slug, includeNotes: Number(includeNotes) };
}

export function shareStore(db: Database, checkLimit?: (owner:number) => void) {
  db.transaction(() => {
    if (db.query("SELECT 1 FROM pragma_table_info('shares') WHERE name='kind'").get()) return;
    db.exec(`
      ALTER TABLE shares RENAME TO legacy_shares;
      CREATE TABLE shares (id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES users, kind TEXT NOT NULL,
        plugin TEXT NOT NULL, collection TEXT NOT NULL, targetId TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', slug TEXT NOT NULL DEFAULT '',
        includeNotes INTEGER NOT NULL DEFAULT 0, UNIQUE(owner,kind,plugin,collection,targetId));
      INSERT INTO shares (id,owner,kind,plugin,collection,targetId)
        SELECT id,owner,'source',plugin,collection,'' FROM legacy_shares;
      DROP TABLE legacy_shares;
      CREATE UNIQUE INDEX share_slug ON shares(slug COLLATE NOCASE) WHERE slug<>'';
    `);
  }).immediate();

  const owned = db.query<Row,[number,string]>("SELECT * FROM shares WHERE owner=? AND id=?");
  const lookup = db.query<Row,[string,string]>("SELECT * FROM shares WHERE id=? OR (slug<>'' AND slug=? COLLATE NOCASE)");
  const dto = ({ owner: _owner, includeNotes, ...row }: Row) => ({ ...row, includeNotes: Boolean(includeNotes), url: "/s/" + (row.slug || row.id) });
  function ensureSlug(slug: string, id: string) {
    if (slug && db.query("SELECT 1 FROM shares WHERE id<>? AND (lower(id)=? OR slug=? COLLATE NOCASE)").get(id,slug,slug))
      throw new WriteError(409,"Share slug already in use");
  }
  return {
    list: (owner: number) => db.query<Row,[number]>("SELECT * FROM shares WHERE owner=? ORDER BY title,plugin,collection,id").all(owner).map(dto),
    lookup: (key: string) => lookup.get(key,key),
    create: db.transaction((owner: number, body: Body) => {
      const kind = body.kind ?? "source";
      if (kind !== "source" && kind !== "custom" && kind !== "page") throw new WriteError(400,"Invalid share kind");
      const plugin = kind === "source" ? field(body.plugin,"plugin",512) : "";
      const collection = kind === "source" ? field(body.collection,"collection",2048) : "";
      const targetId = kind === "source" ? "" : field(body.targetId,"targetId",2048);
      if (kind === "source" ? !plugin || !collection : !targetId) throw new WriteError(400,"Missing share target");
      const target = shareTarget({ kind, plugin, collection, targetId });
      if (!projectShare(db,owner,target,false)) throw new WriteError(404,"Share target unavailable");
      const prior = db.query<Row,[number,string,string,string,string]>("SELECT * FROM shares WHERE owner=? AND kind=? AND plugin=? AND collection=? AND targetId=?").get(owner,kind,plugin,collection,targetId);
      if (prior) return dto(prior);
      checkLimit?.(owner);
      const id = randomBytes(32).toString("base64url");
      const opts = options(body);
      ensureSlug(opts.slug,id);
      if (lookup.get(id,id)) throw new WriteError(409,"Share identifier already in use");
      db.query("INSERT INTO shares(id,owner,kind,plugin,collection,targetId,title,description,slug,includeNotes) VALUES(?,?,?,?,?,?,?,?,?,?)")
        .run(id,owner,kind,plugin,collection,targetId,opts.title,opts.description,opts.slug,opts.includeNotes);
      return dto({id,owner,kind,plugin,collection,targetId,...opts});
    }).immediate,
    update: db.transaction((owner: number, id: string, body: Body) => {
      const row = owned.get(owner,id);
      if (!row || !projectShare(db,owner,shareTarget(row),false)) throw new WriteError(404,"Share unavailable");
      const opts = options(body,row);
      ensureSlug(opts.slug,id);
      db.query("UPDATE shares SET title=?,description=?,slug=?,includeNotes=? WHERE owner=? AND id=?")
        .run(opts.title,opts.description,opts.slug,opts.includeNotes,owner,id);
      return dto({...row,...opts});
    }).immediate,
    revoke: (owner: number, id: string) => db.query("DELETE FROM shares WHERE owner=? AND id=?").run(owner,id)
  };
}
