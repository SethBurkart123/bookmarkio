import { Database } from "bun:sqlite";
import { join } from "node:path";
import { browserBlob, serveBlob } from "./blobs";
import { createHash, randomBytes } from "node:crypto";

import { createLibrary } from "./library";
import { createWriter, WriteError } from "./writes";
import { webAsset, browserOrigin, sessionCookie } from "./web";

const db = new Database(process.env.SYNC_DATABASE || "bookmarkio.sqlite", { create: true });
db.exec(`
  PRAGMA journal_mode=WAL;
  PRAGMA foreign_keys=ON;
  PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (digest TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES users, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS changes (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, owner INTEGER NOT NULL REFERENCES users, entity TEXT NOT NULL, id TEXT NOT NULL,
    field TEXT NOT NULL, value TEXT NOT NULL, stamp TEXT NOT NULL, UNIQUE(owner,entity,id,field));
  CREATE INDEX IF NOT EXISTS owner_cursor ON changes(owner,seq);
  CREATE TABLE IF NOT EXISTS shares (id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES users,
    plugin TEXT NOT NULL, collection TEXT NOT NULL, UNIQUE(owner,plugin,collection));
`);
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const secret = () => randomBytes(32).toString("base64url");
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
class Failure extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
const bad = (message: string): never => {
  throw new Failure(400, message);
};
const label = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.length > 0 && v.length <= max && !v.includes("\0");

type Change = { entity: string; id: string; field: string; stamp: string; value: unknown };
const write = db.query(`INSERT INTO changes(owner,entity,id,field,value,stamp) VALUES(?,?,?,?,?,?)
  ON CONFLICT(owner,entity,id,field) DO UPDATE SET seq=excluded.seq,value=excluded.value,stamp=excluded.stamp
  WHERE excluded.stamp > changes.stamp`);
const read = db.query<{ seq: number; entity: string; id: string; field: string; value: string; stamp: string }, [number, number]>(
  "SELECT seq,entity,id,field,value,stamp FROM changes WHERE owner=? AND seq>? ORDER BY seq LIMIT 257",
);
const exchange = db.transaction((owner: number, cursor: number, changes: Change[]) => {
  for (const c of changes) write.run(owner, c.entity, c.id, c.field, JSON.stringify(c.value), c.stamp);
  const rows = read.iterate(owner, cursor);
  let more = false;
  let bytes = 0;
  const batch = [];
  for (const { seq, value, ...rest } of rows) {
    if (batch.length === 256 || (batch.length && bytes + Buffer.byteLength(value) > 2_000_000)) {
      more = true;
      break;
    }
    bytes += Buffer.byteLength(value);
    batch.push({ ...rest, value: JSON.parse(value) });
    cursor = seq;
  }
  return { cursor, more, changes: batch };
});

const dummy = await Bun.password.hash(secret(), "argon2id");
const attempts = new Map<string, number>();
setInterval(() => attempts.clear(), 60_000).unref();
async function authenticate(register: boolean, data: any, ip: string) {
  if (register && process.env.SYNC_REGISTRATION === "closed") throw new Failure(403, "Registration is closed on this server");
  const count = attempts.get(ip) || 0;
  if (count >= 30) throw new Failure(429, "Try again in a minute");
  attempts.set(ip, count + 1);
  if (
    !label(data.email, 254) ||
    !/^\S+@\S+\.\S+$/.test(data.email.trim()) ||
    !label(data.password, 1024) ||
    (register && data.password.length < 10)
  )
    bad("Enter an email and a password of at least 10 characters");
  const email = data.email.trim().toLowerCase();
  let user = db.query<{ id: number; password: string }, [string]>("SELECT id,password FROM users WHERE email=?").get(email);
  if (register) {
    const password = await Bun.password.hash(data.password, "argon2id");
    const added = db.query("INSERT INTO users(email,password) VALUES(?,?) ON CONFLICT(email) DO NOTHING").run(email, password);
    if (!added.changes) throw new Failure(409, "Email already registered");
    user = { id: Number(added.lastInsertRowid), password };
  } else if (!(await Bun.password.verify(data.password, user?.password ?? dummy)) || !user) {
    throw new Failure(401, "Invalid email or password");
  }
  const token = secret();
  db.query("DELETE FROM sessions WHERE expires<=?").run(Date.now());
  db.query("INSERT INTO sessions VALUES(?,?,?)").run(digest(token), user!.id, Date.now() + 90 * 86400_000);
  return { email, token };
}

const fields: Record<string, Set<string>> = {
  bookmark: new Set([
    "sourceId",
    "accountId",
    "plugin",
    "externalId",
    "url",
    "text",
    "title",
    "author",
    "createdAt",
    "savedAt",
    "meta",
    "note",
    "attachments",
    "transcript",
    "article",
    "pdf",
    "partial",
    "archived",
  ]),
  collection: new Set(["name"]),
  page: new Set(["parentId", "kind", "title", "icon", "markdown", "position", "createdAt", "updatedAt", "private"]),
  tag: new Set(["color", "icon"]),
};
function validate(c: Change) {
  if (
    !c ||
    !Object.hasOwn(fields, c.entity) ||
    !label(c.id, 8192) ||
    !label(c.field, 8192) ||
    typeof c.stamp !== "string" ||
    !/^\d{16}-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(c.stamp) ||
    !Object.hasOwn(c, "value")
  )
    bad("Invalid change");
  if (c.field === "$alive") {
    if (typeof c.value !== "boolean") bad("Invalid existence flag");
  } else if (
    (c.entity === "page" && c.field.startsWith("markdown:")) ||
    (c.entity === "bookmark" && c.field.startsWith("note:"))
  ) {
    if (!/^[a-z]+:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(c.field) || typeof c.value !== "string")
      bad("Invalid collaborative text field");
  } else if (!fields[c.entity]!.has(c.field)) {
    if (
      c.entity !== "bookmark" ||
      !/^(tag|collection|custom|filing):.+/s.test(c.field) ||
      ![null, true, false].includes(c.value as boolean | null)
    )
      bad("Unknown field");
    if (c.field.startsWith("filing:")) {
      let filing;
      try {
        filing = JSON.parse(c.field.slice(7));
      } catch {
        bad("Invalid filing");
      }
      if (
        !Array.isArray(filing) ||
        filing.length !== 4 ||
        !filing.slice(0, 3).every((v) => typeof v === "string") ||
        !Array.isArray(filing[3]) ||
        !filing[3].every((v) => typeof v === "string")
      )
        bad("Invalid filing");
    }
  }
  if (Buffer.byteLength(JSON.stringify(c.value)) > 4 * 1024 * 1024) throw new Failure(413, "Sync field exceeds 4 MiB");
}

type Share = { id: string; plugin: string; collection: string; owner: number };
const publicRows = db.query<{ title: string | null; author: string | null; url: string | null }, [number, string, string]>(`
  WITH members AS (
    SELECT DISTINCT f.owner,f.id FROM changes f
    WHERE f.owner=? AND f.entity='bookmark' AND f.value='true' AND f.field GLOB 'filing:*'
      AND json_extract(substr(f.field,8),'$[1]')=? AND json_extract(substr(f.field,8),'$[2]')=?
  )
  SELECT coalesce(max(CASE c.field WHEN 'title' THEN nullif(json_extract(c.value,'$'),'') END),
           max(CASE c.field WHEN 'text' THEN substr(json_extract(c.value,'$'),1,240) END)) AS title,
         max(CASE c.field WHEN 'url' THEN json_extract(c.value,'$') END) AS url,
         max(CASE c.field WHEN 'author' THEN json_extract(c.value,'$') END) AS author
  FROM members JOIN changes c USING(owner,id)
  WHERE c.entity='bookmark' AND c.field IN ('title','text','author','url','$alive')
  GROUP BY c.id HAVING max(c.field='$alive' AND c.value='true') ORDER BY title,c.id`);
const esc = (v: unknown) => Bun.escapeHTML(typeof v === "string" ? v : "");
function publicShare(id: string) {
  const share = db.query<Share, [string]>("SELECT * FROM shares WHERE id=?").get(id);
  if (!share) throw new Failure(404, "Share unavailable");
  const items = publicRows.all(share.owner, share.plugin, share.collection).map((row) => {
    let href = "";
    try {
      const u = new URL(row.url || "");
      if (["http:", "https:"].includes(u.protocol) && !u.username && !u.password) href = u.href;
    } catch {}
    const title = esc(row.title || href || "Untitled bookmark");
    return (
      "<li>" +
      (href ? '<a rel="noreferrer" href="' + esc(href) + '">' + title + "</a>" : title) +
      (row.author ? " — " + esc(row.author) : "") +
      "</li>"
    );
  });
  const title = esc(share.collection);
  return new Response(
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
      title +
      "</title><main><h1>" +
      title +
      "</h1><ul>" +
      items.join("") +
      "</ul></main></html>",
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        "X-Robots-Tag": "noindex, nofollow",
      },
    },
  );
}
async function body(req: Request) {
  const reader = req.body?.getReader();
  if (!reader) return bad("Expected JSON object");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += Buffer.byteLength(value);
    if (bytes > 8 * 1024 * 1024) {
      await reader.cancel();
      throw new Failure(413, "Request exceeds 8 MiB");
    }
    chunks.push(value);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {}
  return bad("Expected JSON object");
}
const library = createLibrary(db);
const mutate = createWriter(db, validate, (owner, c) => write.run(owner, c.entity, c.id, c.field, JSON.stringify(c.value), c.stamp));
const findSession = db.query<{ owner: number; email: string }, [string, number]>(
  "SELECT owner,email FROM sessions JOIN users ON users.id=sessions.owner WHERE digest=? AND expires>?",
);
const server = Bun.serve({
  hostname: process.env.HOST || "127.0.0.1",
  port: Number(process.env.PORT || 4786),
  maxRequestBodySize: 2 ** 31 - 1,
  async fetch(req, server) {
    try {
      const url = new URL(req.url);
      const path = url.pathname;
      const safe = req.method === "GET" || req.method === "HEAD";
      if (req.method === "GET") {
        const asset = webAsset(path);
        if (asset) return asset;
      }
      if (req.method === "GET" && /^\/s\/[\w-]+$/.test(path)) return publicShare(path.slice(3));
      if (req.method === "POST" && ["/v1/login", "/v1/register"].includes(path)) {
        return json(await authenticate(path.endsWith("/register"), await body(req), server.requestIP(req)?.address || "local"));
      }
      const bearer = req.headers.get("authorization")?.match(/^Bearer ([\w-]{43})$/)?.[1];
      const browser = path.startsWith("/web/") || path.startsWith("/media/") || path.startsWith("/v1/library/");
      if (browser && !safe && (!bearer || path.startsWith("/web/"))) {
        if (req.headers.get("origin") !== browserOrigin(req) || req.headers.get("sec-fetch-site") === "cross-site")
          throw new Failure(403, "Request must come from this app");
        if (req.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json")
          throw new Failure(415, "Expected application/json");
      }
      if (req.method === "POST" && ["/web/login", "/web/register"].includes(path)) {
        const { email, token } = await authenticate(path === "/web/register", await body(req), server.requestIP(req)?.address || "local");
        const res = json({ email });
        res.headers.set("Set-Cookie", sessionCookie(req, token));
        return res;
      }
      const cookie = browser && req.headers.get("cookie")?.match(/(?:^|;\s*)bookmarkio_session=([\w-]{43})(?:;|$)/)?.[1];
      const token = bearer || cookie;
      const session = token ? findSession.get(digest(token), Date.now()) : undefined;
      if (req.method === "GET" && path === "/web/session") return json({ email: session?.email ?? null, registrationOpen: process.env.SYNC_REGISTRATION !== "closed" });
      if (!session || !token) throw new Failure(401, "Sign in required");
      const { owner } = session;
      const directory = join(process.env.SYNC_BLOBS || db.filename + ".blobs", String(owner));
      if (safe && /^\/media\/[a-f0-9]{64}$/.test(path)) return await browserBlob(req, directory, path.slice(7));
      if (req.method === "GET") {
        const res = library.handle(owner, url);
        if (res) return res;
      }
      if (req.method === "POST" && path === "/web/logout") {
        db.query("DELETE FROM sessions WHERE digest=?").run(digest(token));
        return new Response(null, {status: 204, headers: {"Set-Cookie": sessionCookie(req, ""), "Cache-Control": "no-store"}});
      }
      if (req.method === "POST" && ["/v1/library/bookmarks", "/v1/library/pages"].includes(path)) {
        const data = await body(req);
        const isBookmark = path.endsWith("/bookmarks");
        return json(await mutate(owner, isBookmark ? "bookmark" : "page", null, data));
      }
      if (req.method === "PATCH" && ["/v1/library/bookmark", "/v1/library/page"].includes(path)) {
        const id = url.searchParams.get("id");
        if (!id) return bad("An item ID is required");
        return json(await mutate(owner, path.endsWith("/bookmark") ? "bookmark" : "page", id, await body(req)));
      }
      const blob = path.match(/^\/v1\/blobs\/([a-f0-9]{64})$/);
      if (blob) return await serveBlob(req, directory, blob[1]!);
      if (req.method === "POST" && path === "/v1/logout") {
        db.query("DELETE FROM sessions WHERE digest=?").run(digest(token!));
        return new Response(null, { status: 204 });
      }
      if (req.method === "POST" && path === "/v1/exchange") {
        const { cursor, changes } = await body(req);
        if (!Number.isSafeInteger(cursor) || cursor < 0 || !Array.isArray(changes) || changes.length > 256)
          bad("Invalid cursor or change batch");
        for (const c of changes) validate(c);
        return json(exchange.immediate(owner, cursor, changes));
      }
      if (path === "/v1/shares") {
        if (req.method === "GET")
          return json({
            shares: db.query("SELECT id,plugin,collection FROM shares WHERE owner=? ORDER BY plugin,collection").all(owner),
          });
        if (req.method === "POST") {
          const { plugin, collection } = await body(req);
          if (!label(plugin, 512) || !label(collection, 2048)) bad("Expected plugin and collection");
          db.query("INSERT OR IGNORE INTO shares VALUES(?,?,?,?)").run(secret(), owner, plugin, collection);
          return json(
            db
              .query("SELECT id,plugin,collection FROM shares WHERE owner=? AND plugin=? AND collection=?")
              .get(owner, plugin, collection),
          );
        }
      }
      if (req.method === "DELETE" && /^\/v1\/shares\/[\w-]+$/.test(path)) {
        db.query("DELETE FROM shares WHERE owner=? AND id=?").run(owner, path.slice(11));
        return new Response(null, { status: 204 });
      }
      throw new Failure(404, "Route unavailable");
    } catch (err) {
      if (err instanceof Failure || err instanceof WriteError) return json({ error: err.message }, err.status);
      console.error(err);
      return json({ error: "Request failed" }, 500);
    }
  },
});
console.log("Bookmarkio sync listening at", server.url.href);
