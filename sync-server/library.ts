import type { Database, SQLQueryBindings } from "bun:sqlite";
import { textDocument } from "./text";

type Fields = Record<string, unknown>;
type Cue = { start: number; end: number; text: string };
type Key = { entity: string; id: string };
const string = (value: unknown) => (typeof value === "string" ? value : "");
const object = (value: unknown): Fields => (value && typeof value === "object" && !Array.isArray(value) ? (value as Fields) : {});
const members = (f: Fields, prefix: string) =>
  Object.keys(f)
    .filter((k) => k.startsWith(prefix) && f[k] === true)
    .map((k) => k.slice(prefix.length));
const selected = (f: Fields, keys: string[]) => Object.fromEntries(keys.filter((k) => f[k] != null).map((k) => [k, f[k]]));
const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "cache-control": "private, no-store" } });

function cues(value: unknown): Cue[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw, i) => {
    const { start, end, text } = object(raw);
    if (typeof start !== "number" || !Number.isFinite(start) || start < 0 || !string(text).trim()) return [];
    const next = object(value[i + 1]).start;
    const stop = typeof end === "number" && end > start ? end : typeof next === "number" && next > start ? next : start + 5;
    return [{ start, end: stop, text: string(text) }];
  });
}

function queryTerms(q: string) {
  return [...q.matchAll(/"([^"]*)"?|[\p{L}\p{N}]+/gu)]
    .flatMap(([part, phrase]) => {
      const words = (phrase ?? part).match(/[\p{L}\p{N}]+/gu);
      return words ? ['"' + words.join(" ") + '"'] : [];
    })
    .join(" AND ");
}

export function createLibrary(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS library_cursor(owner INTEGER PRIMARY KEY, seq INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS library_items(
      row INTEGER PRIMARY KEY, owner INTEGER NOT NULL, entity TEXT NOT NULL, id TEXT NOT NULL,
      summary TEXT NOT NULL, sort TEXT NOT NULL, first_cue INTEGER, last_cue INTEGER, UNIQUE(owner,entity,id));
    CREATE INDEX IF NOT EXISTS library_sort ON library_items(owner,entity,sort DESC,id);
    CREATE VIRTUAL TABLE IF NOT EXISTS library_words USING fts5(body, tokenize='porter unicode61 remove_diacritics 2');
    CREATE VIRTUAL TABLE IF NOT EXISTS library_cues USING fts5(start UNINDEXED,end UNINDEXED,text, tokenize='porter unicode61 remove_diacritics 2');
  `);
  const fields = db.query<{ field: string; value: string; seq: number }, [number, string, string]>(
    "SELECT field,value,seq FROM changes WHERE owner=? AND entity=? AND id=? ORDER BY field",
  );
  const collectionRemoved = db.query(
    "SELECT 1 FROM changes WHERE owner=? AND entity='collection' AND id=? AND field='$alive' AND value='false'",
  );
  function document(owner: number, entity: string, id: string) {
    const rows = fields.all(owner, entity, id);
    const f: Fields = Object.fromEntries(rows.map((r) => [r.field, JSON.parse(r.value)]));
    if (f.$alive !== true) return;
    const name = entity === "page" ? "markdown" : "note";
    if (Object.keys(f).some((k) => k.startsWith(name + ":"))) {
      const doc = textDocument(f, name);
      try {
        f[name] = doc.getText("body").toString();
      } finally {
        doc.destroy();
      }
    }
    const revision = rows.reduce((seq, r) => Math.max(seq, r.seq), 0);
    if (entity === "page") {
      const markdown = string(f.markdown);
      const summary = {
        id,
        revision,
        title: string(f.title),
        ...selected(f, ["kind", "icon", "position", "parentId", "updatedAt", "createdAt", "private"]),
        excerpt: markdown.slice(0, 220),
      };
      return {
        summary,
        detail: { ...summary, markdown },
        body: [f.title, markdown].join("\n"),
        sort: string(f.updatedAt),
        transcript: [],
      };
    }
    const tags = members(f, "tag:");
    const customCollections = members(f, "custom:").filter((c) => !collectionRemoved.get(owner, c));
    const collections = new Set(members(f, "collection:"));
    for (const filing of members(f, "filing:")) {
      const [, , collection] = JSON.parse(filing);
      collections.add(collection);
    }
    const transcript = cues(f.transcript);
    const attachments = Array.isArray(f.attachments)
      ? f.attachments.map((raw) => {
          const a = object(raw);
          const hash = string(a.sha256);
          return {
            type: string(a.type), ...selected(a, ["url", "bytes"]),
            ...(/^[a-f0-9]{64}$/.test(hash) ? { sha256: hash, href: "/media/" + hash } : {}),
          };
        })
      : [];
    const summary = {
      id,
      revision,
      title: string(f.title),
      text: string(f.text).slice(0, 320),
      author: string(f.author),
      url: string(f.url),
      plugin: string(f.plugin),
      savedAt: string(f.savedAt),
      archived: f.archived === true,
      hasArticle: !!object(f.article).markdown,
      thumbnail: attachments.find(a => a.type === "image" && a.href)?.href,
      tags,
      collections: [...collections],
      customCollections,
    };
    const detail = {
      ...summary,
      text: string(f.text),
      note: string(f.note),
      transcript,
      attachments,
      ...selected(f, ["externalId", "accountId", "createdAt", "article", "pdf", "meta", "partial"]),
    };
    const body = [
      f.title,
      f.text,
      f.author,
      f.note,
      f.url,
      ...tags,
      object(f.article).markdown,
      object(f.pdf).text,
      ...transcript.map((c) => c.text),
    ].join("\n");
    return { summary, detail, body, sort: summary.savedAt, transcript };
  }

  const refresh = db.transaction((owner: number) => {
    const cursor = db.query<{ seq: number }, [number]>("SELECT seq FROM library_cursor WHERE owner=?").get(owner)?.seq ?? 0;
    const last =
      db.query<{ seq: number | null }, [number]>("SELECT max(seq) AS seq FROM changes WHERE owner=?").get(owner)?.seq ?? 0;
    if (cursor === last) return;
    const touched = db
      .query<Key, [number, number, number, number, number]>(
        `
      SELECT entity,id FROM changes WHERE owner=? AND seq>? AND entity IN ('bookmark','page')
      UNION SELECT 'bookmark',b.id FROM changes c JOIN changes b ON b.owner=c.owner AND b.entity='bookmark' AND b.field='custom:'||c.id
      WHERE c.owner=? AND c.seq>? AND c.seq<=? AND c.entity='collection' AND c.field='$alive'`,
      )
      .all(owner, cursor, owner, cursor, last);
    for (const { entity, id } of touched) {
      const old = db
        .query<{ row: number; first_cue: number | null; last_cue: number | null }, [number, string, string]>(
          "SELECT row,first_cue,last_cue FROM library_items WHERE owner=? AND entity=? AND id=?",
        )
        .get(owner, entity, id);
      if (old) {
        db.query("DELETE FROM library_words WHERE rowid=?").run(old.row);
        if (old.first_cue !== null)
          db.query("DELETE FROM library_cues WHERE rowid BETWEEN ? AND ?").run(old.first_cue, old.last_cue);
        db.query("DELETE FROM library_items WHERE row=?").run(old.row);
      }
      const item = document(owner, entity, id);
      if (!item) continue;
      let first: number | null = null,
        end: number | null = null;
      for (const c of item.transcript) {
        end = Number(db.query("INSERT INTO library_cues VALUES(?,?,?)").run(c.start, c.end, c.text).lastInsertRowid);
        first ??= end;
      }
      const row = db
        .query("INSERT INTO library_items(owner,entity,id,summary,sort,first_cue,last_cue) VALUES(?,?,?,?,?,?,?)")
        .run(owner, entity, id, JSON.stringify(item.summary), item.sort, first, end).lastInsertRowid;
      db.query("INSERT INTO library_words(rowid,body) VALUES(?,?)").run(row, item.body);
    }
    db.query("INSERT OR REPLACE INTO library_cursor VALUES(?,?)").run(owner, last);
  });

  function list(owner: number, entity: string, p: URLSearchParams) {
    const offset = Number(p.get("offset") ?? 0),
      limit = Number(p.get("limit") ?? 50);
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200)
      return json({ error: "Invalid page bounds" }, 400);
    const q = p.get("q")?.trim() ?? "";
    if (q.length > 2048) return json({ error: "Search exceeds 2048 characters" }, 400);
    const terms = queryTerms(q);
    if (q && !terms) return json({ items: [], total: 0 });
    const where = ["owner=?", "entity=?"],
      args: SQLQueryBindings[] = [owner, entity];
    if (terms) {
      where.push("library_words MATCH ?");
      args.push(terms);
    }
    if (entity === "bookmark") {
      const status = p.get("status");
      if (status === "inbox" || status === "archive") {
        where.push("summary->>'$.archived'=?");
        args.push(Number(status === "archive"));
      }
      for (const key of ["plugin", "tag", "collection"]) {
        const value = p.get(key);
        if (!value) continue;
        if (key === "plugin") where.push("summary->>'$.plugin'=?");
        if (key === "tag") where.push("EXISTS(SELECT 1 FROM json_each(summary,'$.tags') WHERE value=?)");
        if (key === "collection")
          where.push(
            "? IN (SELECT value FROM json_each(summary,'$.collections') UNION ALL SELECT value FROM json_each(summary,'$.customCollections'))",
          );
        args.push(value);
      }
    }
    const from =
      " FROM library_items " +
      (terms ? "JOIN library_words ON library_words.rowid=library_items.row " : "") +
      "WHERE " +
      where.join(" AND ");
    const total = db.query<{ n: number }, SQLQueryBindings[]>("SELECT count(*) AS n" + from).get(...args)!.n;
    const rows = db
      .query<{ summary: string; first_cue: number | null; last_cue: number | null }, SQLQueryBindings[]>(
        "SELECT summary,first_cue,last_cue" + from + " ORDER BY " + (terms ? "rank, " : "") + "sort DESC,id LIMIT ? OFFSET ?",
      )
      .all(...args, limit, offset);
    return json({
      total,
      items: rows.map((r) => {
        const item = JSON.parse(r.summary);
        if (terms && r.first_cue !== null)
          item.moments = db
            .query(
              "SELECT start,end,text FROM library_cues WHERE library_cues MATCH ? AND rowid BETWEEN ? AND ? ORDER BY rank,start LIMIT 16",
            )
            .all(terms, r.first_cue, r.last_cue);
        return item;
      }),
    });
  }

  function handle(owner: number, url: URL): Response | undefined {
    const route = url.pathname.slice("/v1/library/".length);
    if (!url.pathname.startsWith("/v1/library/") || !["bookmarks", "pages", "bookmark", "page", "facets"].includes(route)) return;
    refresh.immediate(owner);
    if (route === "bookmarks" || route === "pages") return list(owner, route.slice(0, -1), url.searchParams);
    if (route !== "facets") {
      const item = document(owner, route, url.searchParams.get("id") ?? "");
      return item ? json(item.detail) : json({ error: "Item unavailable" }, 404);
    }
    const values = (sql: string) =>
      db
        .query<{ value: string }, [number]>(sql)
        .all(owner)
        .map((r) => r.value);
    const plugins = values(
      "SELECT DISTINCT summary->>'$.plugin' AS value FROM library_items WHERE owner=? AND entity='bookmark' AND value<>'' ORDER BY value",
    );
    const tags = values(
      "SELECT DISTINCT j.value FROM library_items,json_each(summary,'$.tags') j WHERE owner=? ORDER BY j.value",
    );
    const feed = values(
      "SELECT DISTINCT j.value FROM library_items,json_each(summary,'$.collections') j WHERE owner=? ORDER BY j.value",
    );
    const collections = new Map(feed.map((name) => [name, { id: name, name, custom: false }]));
    for (const { id, name } of db
      .query<{ id: string; name: string }, [number]>(
        `SELECT a.id,n.value->>'$' AS name FROM changes a JOIN changes n USING(owner,entity,id)
      WHERE a.owner=? AND a.entity='collection' AND a.field='$alive' AND a.value='true' AND n.field='name' AND json_type(n.value)='text'`,
      )
      .all(owner))
      collections.set(id, { id, name, custom: true });
    return json({ plugins, tags, collections: [...collections.values()].sort((a, b) => a.name.localeCompare(b.name)) });
  }
  return { handle };
}
