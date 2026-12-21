import { Database } from "bun:sqlite";
import { join } from "node:path";
import { browserBlob, serveBlob } from "./blobs";
import { randomBytes } from "node:crypto";
import { existsSync, renameSync } from "node:fs";
import { accountStore, digest, secret } from "./accounts";
import { createBilling } from "./billing";

import { shareStore, shareTarget } from "./shares";
import { projectShare } from "./public-data";
import { renderShowcase } from "./showcase";
import { collectionFeed } from "./rss";
import { hostedEvents } from "./events";
import { hostedPages } from "./hosted-pages";
import { hostedLibrary } from "./hosted-library";
import { render, samples } from "./renderers.js";
import { createLibrary } from "./library";
import { createWriter, relayStamp, WriteError } from "./writes";
import { webAsset, browserOrigin, sessionCookie } from "./web";
import { isDatabase } from "./page-model";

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
  CREATE INDEX IF NOT EXISTS active_bookmark_tags ON changes(owner,field)
    WHERE entity='bookmark' AND field GLOB 'tag:*' AND value='true';
  CREATE INDEX IF NOT EXISTS owner_cursor ON changes(owner,seq);
  CREATE TABLE IF NOT EXISTS shares (id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES users,
    plugin TEXT NOT NULL, collection TEXT NOT NULL, UNIQUE(owner,plugin,collection));
`);
const accounts = accountStore(db, blobDirectory);
const billing = createBilling(db);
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
function writeChange(owner: number, c: Change) {
  const result = write.run(owner,c.entity,c.id,c.field,JSON.stringify(c.value),c.stamp);
  if (result.changes && c.entity === "tag" && c.field === "$alive" && c.value === false)
    db.query("DELETE FROM shares WHERE owner=? AND kind='tag' AND targetId=?").run(owner,c.id);
}
const read = db.query<{ seq: number; entity: string; id: string; field: string; value: string; stamp: string }, [number, number]>(
  "SELECT seq,entity,id,field,value,stamp FROM changes WHERE owner=? AND seq>? ORDER BY seq LIMIT 257",
);
const exchange = db.transaction((owner: number, cursor: number, changes: Change[]) => {
  for (const c of changes) writeChange(owner,c);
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
function limitAttempts(ip:string) {
  const count = attempts.get(ip) || 0;
  if (count >= 30) throw new Failure(429, "Try again in a minute");
  attempts.set(ip, count + 1);
}
async function authenticate(register: boolean, data: any, ip: string) {
  if (register && process.env.SYNC_REGISTRATION === "closed") throw new Failure(403, "Registration is closed on this server");
  limitAttempts(ip);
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
    const added = db.query("INSERT INTO users(id,email,password,trialEndsAt) VALUES(?,?,?,?) ON CONFLICT(email) DO NOTHING").run(randomBytes(6).readUIntBE(0,6), email, password, accounts.trial());
    if (!added.changes) throw new Failure(409, "Email already registered");
    user = { id: Number(added.lastInsertRowid), password };
  } else if (!(await Bun.password.verify(data.password, user?.password ?? dummy)) || !user) {
    throw new Failure(401, "Invalid email or password");
  }
  const token = secret();
  db.query("DELETE FROM sessions WHERE expires<=?").run(Date.now());
  if (!db.query("INSERT INTO sessions SELECT ?,id,? FROM users WHERE id=? AND password=?").run(digest(token), Date.now() + 90 * 86400_000, user!.id, user!.password).changes) throw new Failure(401,"Sign in again");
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
  view: new Set(["name", "query"]),
  collection: new Set(["name"]),
  page: new Set(["parentId", "kind", "title", "icon", "markdown", "database", "position", "createdAt", "updatedAt", "private"]),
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
  } else if (c.entity === "page" && c.field === "database") {
    if (c.value !== null && !isDatabase(c.value)) bad("Invalid database");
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

const shares = shareStore(db, accounts.share);
const ownerVersion = db.query<{ seq: number }, [number]>("SELECT coalesce(max(seq),0) AS seq FROM changes WHERE owner=?");
// Reuse a projection while a visitor loads its thumbnails. Any library change invalidates it.
const projections = new Map<string, {version: number; notes: boolean; result: ReturnType<typeof projectShare>}>();
const shareHeaders = {
  "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY", "X-Robots-Tag": "noindex, nofollow",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
};
function blobDirectory(owner: number) { return join(process.env.SYNC_BLOBS || db.filename + ".blobs", String(owner)); }

function publicShare(req: Request, path: string) {
  const route = /^\/s\/([\w-]+)(?:\/(rss\.xml|blob\/([a-f0-9]{64})))?\/?$/.exec(path);
  const share = route && shares.lookup(route[1]!);
  if (!share) throw new Failure(404, "Share unavailable");
  const { seq } = ownerVersion.get(share.owner)!;
  let cached = projections.get(share.id);
  if (!cached || cached.version !== seq || cached.notes !== !!share.includeNotes) {
    cached = {version: seq, notes: !!share.includeNotes, result: projectShare(db, share.owner, shareTarget(share), !!share.includeNotes)};
    if (projections.size >= 8) projections.delete(projections.keys().next().value!);
    projections.set(share.id, cached);
  }
  const projection = cached.result;
  if (!projection) throw new Failure(404, "Share unavailable");
  const hash = route[3];
  if (hash) {
    if (!projection.hashes.has(hash)) throw new Failure(404, "Image unavailable");
    return browserBlob(req, blobDirectory(share.owner), hash, true);
  }
  const data = { ...projection.data, title: share.title || projection.data.title, description: share.description || "" };
  const base = browserOrigin(req) + "/s/" + (share.slug || share.id);
  const feed = route[2] === "rss.xml";
  if (feed && data.kind === "page") throw new Failure(404, "Feed unavailable");
  const content = req.method === "HEAD" ? null : feed ? collectionFeed(data, data.description, base) : renderShowcase(data, base);
  return new Response(content, {headers: {...shareHeaders, "Content-Type": feed ? "application/rss+xml; charset=utf-8" : "text/html; charset=utf-8"}});
}
async function rawBody(req: Request) {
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
  return Buffer.concat(chunks).toString("utf8");
}
async function body(req: Request) {
  const raw = await rawBody(req);
  try {
    const data = JSON.parse(raw);
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {}
  return bad("Expected JSON object");
}
const library = createLibrary(db);
const events = hostedEvents(db, library);
const mutate = createWriter(db, validate, writeChange);
const hosted = hostedLibrary(db, library, mutate, (owner, change) => {
  validate(change);
  writeChange(owner,change);
}, body);
const pages = hostedPages(db, library, mutate, (owner, id) => {
  const { stamp } = db.query<{ stamp: string }, [number, string]>(
    "SELECT max(stamp) AS stamp FROM changes WHERE owner=? AND entity='page' AND id=?"
  ).get(owner, id)!;
  write.run(owner, "page", id, "$alive", "false", relayStamp(stamp));
}, body);
const findSession = db.query<{ owner: number; email: string }, [string, number]>(
  "SELECT owner,email FROM sessions JOIN users ON users.id=sessions.owner WHERE digest=? AND expires>?",
);
function collectBlobs() {
  for (const {id} of db.query<{id:number},[]>("SELECT id FROM users").all())
    db.transaction(() => accounts.collect(id)).immediate();
}
collectBlobs();
setInterval(collectBlobs, 24*60*60_000).unref();
const publishBlob = db.transaction((owner:number,part:string,path:string,bytes:number) => {
  accounts.blob(owner, existsSync(path) ? 0 : bytes);
  renameSync(part,path);
}).immediate;
const server = Bun.serve({
  hostname: process.env.HOST || "127.0.0.1",
  port: Number(process.env.PORT || 4786),
  maxRequestBodySize: 2 ** 31 - 1,
  async fetch(req, server) {
    try {
      const url = new URL(req.url);
      const accountAlias = url.pathname.match(/^\/api\/device-sync\/(account|password|billing\/(?:checkout|portal))$/);
      const path = accountAlias ? "/v1/" + accountAlias[1] : url.pathname;
      const safe = req.method === "GET" || req.method === "HEAD";
      if (req.method === "GET") {
        const asset = webAsset(path);
        if (asset) return asset;
      }
      if (safe && path.startsWith("/s/")) return await publicShare(req, path);
      if (req.method === "POST" && ["/v1/login", "/v1/register"].includes(path)) {
        return json(await authenticate(path.endsWith("/register"), await body(req), server.requestIP(req)?.address || "local"));
      }
      if (path === "/v1/billing/webhook" && req.method === "POST") return await billing.webhook(req, await rawBody(req));
      const accountRoute = ["/v1/account","/v1/password","/v1/billing/checkout","/v1/billing/portal"].includes(path);
      const resetRoute = ["/v1/password-reset/request","/v1/password-reset/confirm"].includes(path);
      const bearer = req.headers.get("authorization")?.match(/^Bearer ([\w-]{43})$/)?.[1];
      const browser = path.startsWith("/api/") || accountRoute || resetRoute || path.startsWith("/web/") || path.startsWith("/media/") || path.startsWith("/v1/library/") || path === "/v1/shares" || path.startsWith("/v1/shares/");
      if (browser && !safe && (!bearer || path.startsWith("/web/"))) {
        const nativeReset = resetRoute && !["origin","cookie","sec-fetch-site"].some(name => req.headers.has(name));
        if (!nativeReset && (req.headers.get("origin") !== browserOrigin(req) || req.headers.get("sec-fetch-site") === "cross-site"))
          throw new Failure(403, "Request must come from this app");
        if ((!path.startsWith("/api/") || req.body !== null) && req.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json")
          throw new Failure(415, "Expected application/json");
      }
      if (resetRoute && req.method === "POST") {
        limitAttempts(server.requestIP(req)?.address || "local");
        const data = await body(req);
        if (path.endsWith("/request")) await accounts.request(data.email);
        else await accounts.confirm(data.token,data.newPassword);
        return new Response(null,{status:204});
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
      if (req.method === "GET" && path === "/api/runtime") return json({ hosted: true, authenticated: !!session, email: session?.email ?? null, registrationOpen: process.env.SYNC_REGISTRATION !== "closed", passwordResetEnabled: Boolean(process.env.SYNC_MAIL_WEBHOOK) });
      if (req.method === "GET" && path === "/api/samples") return json(samples.flatMap((b) => {
        try {
          const view = render(b, "card");
          return view ? [{ ...b, view }] : [];
        } catch { return []; } // one renderer that throws loses its card, not the welcome's whole library
      }));
      if (req.method === "GET" && path === "/web/session") return json({ email: session?.email ?? null, registrationOpen: process.env.SYNC_REGISTRATION !== "closed", passwordResetEnabled: Boolean(process.env.SYNC_MAIL_WEBHOOK) });
      if (!session || !token) throw new Failure(401, "Sign in required");
      const expectedAccount = req.headers.get("x-bookmarkio-account");
      if (expectedAccount && expectedAccount !== encodeURIComponent(session.email)) throw new Failure(401, "Account changed");
      const { owner } = session;
      if (req.method === "GET" && path === "/api/events") {
        server.timeout(req, 0);
        const key = digest(token);
        return events(owner, req, () => findSession.get(key, Date.now())?.owner === owner);
      }
      const directory = blobDirectory(owner);
      if (path.startsWith("/api/")) {
        const res = await pages(owner, req, url) ?? await hosted(owner, req, url);
        if (res) return res;
      }
      if (accountRoute) {
        if (req.method === "GET" && path === "/v1/account") return json({...accounts.info(owner),...billing.status(owner)});
        if (req.method === "POST" && path === "/v1/billing/checkout") return await billing.session(owner,"checkout",(await body(req)).plan);
        if (req.method === "POST" && path === "/v1/billing/portal") return await billing.session(owner,"portal");
        if ((req.method === "DELETE" && path === "/v1/account") || (req.method === "POST" && path === "/v1/password")) {
          const data = await body(req);
          if (path === "/v1/password") await accounts.change(owner,data.password,data.newPassword);
          else await accounts.remove(owner,data.password,billing.close);
          return new Response(null,{status:204,headers:{"Set-Cookie":sessionCookie(req,"")}});
        }
      }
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
      if (blob) {
        const {storageBytes,storageLimitBytes} = accounts.limits(owner);
        const remaining = storageLimitBytes === null ? null : Math.max(0,storageLimitBytes-storageBytes);
        return await serveBlob(req, directory, blob[1]!, (part,path,bytes) => publishBlob(owner,part,path,bytes), remaining);
      }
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
      const appShare = path === "/api/device-sync/shares" || path.startsWith("/api/device-sync/shares/");
      const sharePath = appShare ? path.replace("/api/device-sync/", "/v1/") : path;
      const shareDto = (s: ReturnType<typeof shares.create>) => appShare ? { ...s, url: new URL(s.url, browserOrigin(req)).href } : s;
      if (sharePath === "/v1/shares") {
        if (req.method === "GET") return json(appShare ? shares.list(owner).map(shareDto) : { shares: shares.list(owner) });
        if (req.method === "POST") return json(shareDto(shares.create(owner, await body(req))));
      }
      const shareId = sharePath.match(/^\/v1\/shares\/([\w-]+)$/)?.[1];
      if (shareId && req.method === "PATCH") return json(shareDto(shares.update(owner, shareId, await body(req))));
      if (shareId && req.method === "DELETE") {
        shares.revoke(owner, shareId);
        projections.delete(shareId);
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
