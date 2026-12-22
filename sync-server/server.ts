import { Database } from "bun:sqlite";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { existsSync, renameSync } from "node:fs";
import { advertiser } from "./advertise";
import { browserBlob, saveBlob, serveBlob } from "./blobs";
import { accountStore, digest, secret } from "./accounts";
import { createBilling } from "./billing";
import { publicationStore } from "./publications";
import { hostedEvents } from "./events";
import { hostedPages } from "./hosted-pages";
import { hostedLibrary } from "./hosted-library";
import { render, samples } from "./renderers.js";
import { createLibrary } from "./library";
import { createWriter, relayStamp, WriteError } from "./writes";
import { webAsset, linkEditor, browserOrigin, sessionCookie, signedOut } from "./web";
import { isDatabase } from "./page-model";
import { editText, textDocument } from "./text";
import { userStore, userId, type Registration } from "./users";
import { libraryQuery } from "../src/database";
import { permissions as permissionStore } from "./permissions";
import { shareRoutes } from "./share-routes";
import { collabService, type CollabSocket } from "./collab";
import { byLink, collabRoutes } from "./collab-routes";
import { peopleRoutes } from "./people-routes";
import { json, UPGRADED, type Routes } from "./routes";

/** Bumped when a route or the document format changes in a way clients should know about. */
export const PROTOCOL = 2;
export const VERSION = "0.2.0";

export type SyncServerOptions = {
  /** The SQLite file; blobs go in a folder beside it unless blobs is set. */
  database: string;
  blobs?: string;
  hostname?: string;
  port?: number;
  /** Who may create an account once the first one exists; admins change it later. Default "open". */
  registration?: Registration;
  /** Shown in apps that connect, until an admin renames it. */
  name?: string;
  /** Embedded in the desktop app or a test: keeps quiet in the log. */
  embedded?: boolean;
  /** Serves the web app at / (default true). */
  web?: boolean;
  /** When set, the first account can only be made with this as its invite: the desktop app sets it while it hosts, so nobody else on the network gets there first. */
  setupToken?: string;
};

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
const RELAY = "00000000-0000-4000-8000-000000000001";

/**
 * One Bookmarkio sync server: accounts, the library change log, live page documents with presence, blobs and public
 * shares. Runs on its own (index.ts) or inside the desktop app, which hosts it for phones and other computers.
 */
export async function createSyncServer(options: SyncServerOptions) {
  const db = new Database(options.database, { create: true });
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
  const timers: Timer[] = [];
  const blobDirectory = (owner: number) => join(options.blobs || db.filename + ".blobs", String(owner));
  const accounts = accountStore(db, blobDirectory);
  const billing = createBilling(db);
  const users = userStore(db, { registration: options.registration, name: options.name, setupToken: options.setupToken });
  const permissions = permissionStore(db);

  const textFields = db.query<{ field: string; value: string; stamp: string }, [number, string]>(
    "SELECT field,value,stamp FROM changes WHERE owner=? AND entity='page' AND id=? AND (field='$alive' OR field GLOB 'markdown:*' OR field='markdown')",
  );
  function legacyText(owner: number, page: string) {
    const rows = textFields.all(owner, page);
    const f: Record<string, unknown> = Object.fromEntries(rows.map((r) => [r.field, JSON.parse(r.value)]));
    if (!rows.some((r) => r.field.startsWith("markdown:"))) return typeof f.markdown === "string" ? f.markdown : undefined;
    const doc = textDocument(f, "markdown");
    try {
      return doc.getText("body").toString();
    } finally {
      doc.destroy();
    }
  }
  let bridging = false;
  const collab = collabService(db, {
    legacyText,
    writeLegacy(owner, page, markdown) {
      const rows = db.query<{ field: string; value: string; stamp: string }, [number, string]>(
        "SELECT field,value,stamp FROM changes WHERE owner=? AND entity='page' AND id=?",
      ).all(owner, page);
      const f: Record<string, unknown> = Object.fromEntries(rows.map((r) => [r.field, JSON.parse(r.value)]));
      if (f.$alive !== true) return;
      const doc = textDocument(f, "markdown");
      try {
        const texts = Object.keys(f).some((k) => k.startsWith("markdown:"));
        const current = texts ? doc.getText("body").toString() : f.markdown === undefined ? undefined : String(f.markdown);
        // A page with no text field yet gets one even when empty: other devices only show a page that has its text.
        if (current === markdown && (texts || f.markdown !== undefined)) return;
        const stamp = relayStamp(rows.reduce((max, r) => (r.stamp > max ? r.stamp : max), ""));
        bridging = true;
        db.transaction(() => {
          writeChange(owner, { entity: "page", id: page, field: "markdown:" + RELAY, value: editText(doc, markdown), stamp });
          writeChange(owner, { entity: "page", id: page, field: "updatedAt", value: new Date().toISOString(), stamp });
        }).immediate();
      } finally {
        bridging = false;
        doc.destroy();
      }
    },
  });

  const write = db.query(`INSERT INTO changes(owner,entity,id,field,value,stamp) VALUES(?,?,?,?,?,?)
    ON CONFLICT(owner,entity,id,field) DO UPDATE SET seq=excluded.seq,value=excluded.value,stamp=excluded.stamp
    WHERE excluded.stamp > changes.stamp`);
  /** Who is on owner's live pages is checked again: after a sharing change, or a page moved, deleted or made private. */
  function recheck(owner: number) {
    collab.recheck((d) => d.owner === owner && d.user !== owner, socketRole);
  }
  const socketRole = (d: CollabSocket["data"]) => permissions.roleOf(d.user, d.owner, d.page, d.link);
  // A link expires by time alone, with no change to check it on.
  timers.push(setInterval(() => collab.recheck((d) => !!d.link, socketRole), 1000));
  // A sync batch can move many pages; their owners are checked once, after it.
  const rechecks = new Set<number>();
  function recheckSoon(owner: number) {
    if (!rechecks.size) queueMicrotask(() => {
      for (const o of rechecks) recheck(o);
      rechecks.clear();
    });
    rechecks.add(owner);
  }
  function writeChange(owner: number, c: Change) {
    const result = write.run(owner,c.entity,c.id,c.field,JSON.stringify(c.value),c.stamp);
    if (result.changes && c.entity === "page" && (c.field === "private" || c.field === "parentId" || c.field === "$alive")) recheckSoon(owner);
    if (result.changes && c.entity === "tag" && c.field === "$alive" && c.value === false)
      db.query("DELETE FROM shares WHERE owner=? AND kind='tag' AND targetId=?").run(owner,c.id);
    // A deleted page lets go of whoever has it open, however it was deleted.
    if (result.changes && c.entity === "page" && c.field === "$alive" && c.value === false) collab.deleted(owner, c.id);
    // An older app's (or the hosted API's) edit to a page's text reaches its live document. A page whose document came
    // before it gets its text from that document now: other devices only show a page that has its text.
    if (result.changes && !bridging && c.entity === "page" && (c.field.startsWith("markdown:") || c.field === "markdown" || (c.field === "$alive" && c.value === true)))
      collab.legacyChanged(owner, c.id);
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
  timers.push(setInterval(() => attempts.clear(), 60_000));
  function limitAttempts(ip: string, max = 30) {
    const count = attempts.get(ip) || 0;
    if (count >= max) throw new Failure(429, "Try again in a minute");
    attempts.set(ip, count + 1);
  }
  async function authenticate(register: boolean, data: any, ip: string) {
    if (register && users.registration() === "closed") throw new Failure(403, "This server isn't taking new accounts");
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
      user = db.transaction(() => {
        const role = users.admit(data.invite);
        const added = db.query("INSERT INTO users(id,email,password,trialEndsAt) VALUES(?,?,?,?) ON CONFLICT(email) DO NOTHING").run(randomBytes(6).readUIntBE(0,6), email, password, accounts.trial());
        if (!added.changes) throw new Failure(409, "That email already has an account here. Sign in instead");
        users.created(Number(added.lastInsertRowid), role, data.name);
        return { id: Number(added.lastInsertRowid), password };
      }).immediate();
    } else if (!(await Bun.password.verify(data.password, user?.password ?? dummy)) || !user) {
      throw new Failure(401, "Invalid email or password");
    }
    const token = secret();
    users.startSession(token, user!.id, user!.password, data.device);
    return { email, token, user: users.profile(user!.id) };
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
  const sharing = shareRoutes(db, permissions, publicationStore(db, accounts.share), {
    blobs: blobDirectory, origin: browserOrigin, body: (req) => body(req),
    editor: options.web === false ? undefined : linkEditor,
    profile: (email) => users.lookup(email),
    // Anyone whose access a change took away leaves the page's live document at once.
    changed: (owner) => recheck(owner),
    sourceRows: (owner, database) => database.sources.flatMap((s) => {
      if (s.kind !== "library") return [];
      const params = new URLSearchParams(s.q ? { q: s.q } : {});
      for (const [key, value] of Object.entries(libraryQuery(s.filters))) for (const v of [value ?? []].flat()) params.append(key, String(v));
      return library.ids(owner, "bookmark", params, Math.min(s.limit ?? 500, 500));
    }),
  });
  const events = hostedEvents(db, library);
  const mutate = createWriter(db, validate, writeChange);
  const hosted = hostedLibrary(db, library, mutate, (owner, change) => {
    validate(change);
    writeChange(owner,change);
  }, body, {
    directory: blobDirectory,
    save: (owner, sha, data) => saveBlob(blobDirectory(owner), sha, data, (part,path,bytes) => publishBlob(owner,part,path,bytes)),
  });
  const pages = hostedPages(db, library, mutate, (owner, id) => {
    const { stamp } = db.query<{ stamp: string }, [number, string]>(
      "SELECT max(stamp) AS stamp FROM changes WHERE owner=? AND entity='page' AND id=?"
    ).get(owner, id)!;
    writeChange(owner, { entity: "page", id, field: "$alive", value: false, stamp: relayStamp(stamp) });
  }, body);
  function collectBlobs() {
    for (const {id} of db.query<{id:number},[]>("SELECT id FROM users").all())
      db.transaction(() => accounts.collect(id)).immediate();
  }
  collectBlobs();
  timers.push(setInterval(collectBlobs, 24*60*60_000));
  const publishBlob = db.transaction((owner:number,part:string,path:string,bytes:number) => {
    accounts.blob(owner, existsSync(path) ? 0 : bytes);
    renameSync(part,path);
  }).immediate;

  /** A sign-in ends: its row goes, and the pages it has open close. */
  function endSession(key: string) {
    users.endSession(key);
    collab.signOut({ sessions: new Set([key]) });
  }
  /** After a new password: accounts.ts has ended every sign-in of the account; their open pages close too. */
  const passwordChanged = (owner: number) => collab.signOut({ user: owner });
  /** Deletes an account and all it has here; erase is how (an admin's removal, or the owner with their password). */
  async function deleteAccount(owner: number, erase = () => accounts.erase(owner, billing.close)) {
    const { email } = users.profile(owner); // its invites go with it, so read it before the account goes
    await erase();
    collab.forget(owner);
    permissions.forgetOwner(owner, email);
  }
  /**
   * Sharing: the Share panel (/v1/page-access/<owner|me>/<page>[/action]), pages shared with you and publications, also
   * as /api/... and /api/device-sync/... for the apps.
   */
  const sharingRoutes: Routes = ({ req, path, owner }) => {
    const at = path.replace(/^\/api\/(?:device-sync\/)?(page-access|shared-pages)(?=\/|$)/, "/v1/$1");
    if (!/^\/v1\/(page-access\/|shared-pages$|shares(\/|$))|^\/api\/device-sync\/shares(\/|$)/.test(at)) return;
    return sharing.api(req, at, { owner, email: users.profile(owner).email });
  };
  const livePages = collabRoutes({ collab, users, permissions, body, legacyText, embedded: sharing.embedded });
  /** The routes this server adds for people, live pages and sharing; each group answers what it knows. */
  const signedRoutes: Routes[] = [
      livePages,
      peopleRoutes({ users, collab, body, endSession, deleteAccount, renamed: () => void announce(users.serverName()) }),
    sharingRoutes,
  ];
  const serverInfo = () => ({
    name: users.serverName(), version: VERSION, protocol: PROTOCOL,
    registration: users.registration(), firstRun: users.userCount() === 0,
    features: ["accounts", "exchange", "collab", "presence", "invites", "page-access", "blobs", "shares"],
  });

  const server = Bun.serve<CollabSocket["data"]>({
    hostname: options.hostname ?? "127.0.0.1",
    port: options.port ?? 4786,
    maxRequestBodySize: 2 ** 31 - 1,
    websocket: collab.websocket,
    async fetch(req, server) {
      try {
        const url = new URL(req.url);
        const accountAlias = url.pathname.match(/^\/api\/device-sync\/(account|password|billing\/(?:checkout|portal))$/);
        const path = accountAlias ? "/v1/" + accountAlias[1] : url.pathname;
        const safe = req.method === "GET" || req.method === "HEAD";
        if (req.method === "GET" && options.web !== false) {
          const asset = webAsset(path);
          if (asset) return asset;
        }
        if (req.method === "GET" && path === "/v1/server") return json(serverInfo());
        if (req.method === "GET" && path === "/health") return json({ ok: true });
        if (safe && (path.startsWith("/s/") || path.startsWith("/p/") || path.startsWith("/page/"))) {
          // A signed-in reader may get more than a link gives: an invite of their own.
          const cookie = path.startsWith("/s/") ? undefined : req.headers.get("cookie")?.match(/(?:^|;\s*)bookmarkio_session=([\w-]{43})(?:;|$)/)?.[1];
          const reader = cookie ? users.session(digest(cookie)) : undefined;
          const res = sharing.serve(req, path, reader ?? undefined);
          if (res) return res;
          throw new Failure(404, "Page unavailable");
        }
        if (req.method === "POST" && ["/v1/login", "/v1/register"].includes(path)) {
          return json(await authenticate(path.endsWith("/register"), await body(req), server.requestIP(req)?.address || "local"));
        }
        if (path === "/v1/billing/webhook" && req.method === "POST") return await billing.webhook(req, await rawBody(req));
        const accountRoute = ["/v1/account","/v1/password","/v1/billing/checkout","/v1/billing/portal"].includes(path);
        const resetRoute = ["/v1/password-reset/request","/v1/password-reset/confirm"].includes(path);
        const bearer = req.headers.get("authorization")?.match(/^Bearer ([\w-]{43})$/)?.[1];
        const socket = req.headers.get("upgrade")?.toLowerCase() === "websocket";
        const browser = path.startsWith("/api/") || accountRoute || resetRoute || path.startsWith("/web/") || path.startsWith("/media/") || path.startsWith("/v1/library/") || path === "/v1/shares" || path.startsWith("/v1/shares/");
        if (browser && !safe && (!bearer || path.startsWith("/web/"))) {
          const nativeReset = resetRoute && !["origin","cookie","sec-fetch-site"].some(name => req.headers.has(name));
          if (!nativeReset && (req.headers.get("origin") !== browserOrigin(req) || req.headers.get("sec-fetch-site") === "cross-site"))
            throw new Failure(403, "Request must come from this app");
          const expected = path === "/api/files" ? "multipart/form-data" : "application/json"; // uploads are the one form post
          if ((!path.startsWith("/api/") || req.body !== null) && req.headers.get("content-type")?.split(";")[0]?.trim() !== expected)
            throw new Failure(415, "Expected " + expected);
        }
        const linked = byLink(path);
        // A browser's WebSocket carries the cookie to any page that opens one, so a cookie socket must come from this app.
        // Browsers always name an origin; an app opening a link without an account has neither.
        if (socket && !bearer && !(linked && !req.headers.has("origin")) && req.headers.get("origin") !== browserOrigin(req))
          throw new Failure(403, "Request must come from this app");
        if (resetRoute && req.method === "POST") {
          limitAttempts(server.requestIP(req)?.address || "local");
          const data = await body(req);
          if (path.endsWith("/request")) await accounts.request(data.email);
          else passwordChanged(await accounts.confirm(data.token, data.newPassword));
          return new Response(null,{status:204});
        }
        if (req.method === "POST" && ["/web/login", "/web/register"].includes(path)) {
          const data = await body(req);
          const { email, token } = await authenticate(path === "/web/register", { ...data, device: data.device ?? "Web browser" }, server.requestIP(req)?.address || "local");
          const res = json({ email });
          res.headers.set("Set-Cookie", sessionCookie(req, token));
          return res;
        }
        const cookie = (browser || socket) && req.headers.get("cookie")?.match(/(?:^|;\s*)bookmarkio_session=([\w-]{43})(?:;|$)/)?.[1];
        const token = bearer || cookie;
        const session = token ? users.session(digest(token)) : undefined;
        const registrationOpen = users.registration() !== "closed";
        if (req.method === "GET" && path === "/api/runtime") return json({ hosted: true, authenticated: !!session, email: session?.email ?? null, registrationOpen, inviteRequired: users.registration() === "invite", passwordResetEnabled: Boolean(process.env.SYNC_MAIL_WEBHOOK), user: session ? users.profile(session.owner) : null });
        if (req.method === "GET" && path === "/api/samples") return json(samples.flatMap((b) => {
          try {
            const view = render(b, "card");
            return view ? [{ ...b, view }] : [];
          } catch { return []; } // one renderer that throws loses its card, not the welcome's whole library
        }));
        if (req.method === "GET" && path === "/web/session") return json({ email: session?.email ?? null, registrationOpen, inviteRequired: users.registration() === "invite", passwordResetEnabled: Boolean(process.env.SYNC_MAIL_WEBHOOK) });
        if (linked) {
          // Counted apart from sign-ins, and far looser: an open page asks a few times a minute, and people share an address.
          if (!session) limitAttempts("link " + (server.requestIP(req)?.address || "local"), 600);
          const res = await livePages({ req, url, path, owner: session?.owner, key: session && token ? digest(token) : undefined, server });
          if (res === UPGRADED) return undefined as unknown as Response;
          if (res) return res;
        }
        if (!session || !token) throw new Failure(401, "Sign in required");
        const expectedAccount = req.headers.get("x-bookmarkio-account");
        if (expectedAccount && expectedAccount !== encodeURIComponent(session.email)) throw new Failure(401, "Account changed");
        // A browser socket can't send that header: the web app names the account it opened the page as in the address.
        const socketAccount = socket ? url.searchParams.get("account") : null;
        if (socketAccount !== null && socketAccount !== session.email) throw new Failure(401, "Account changed");
        const { owner } = session;
        const key = digest(token);
        users.seen(key);
        if (req.method === "GET" && path === "/api/events") {
          server.timeout(req, 0); // a long-lived stream of library changes for the web app
          return events(owner, req, () => users.session(key)?.owner === owner);
        }

        for (const routes of signedRoutes) {
          const res = await routes({ req, url, path, owner, key, server });
          if (res === UPGRADED) return undefined as unknown as Response;
          if (res) return res;
        }

        if (req.method === "GET" && path === "/api/media/usage") return json(accounts.usage(owner));
        // It keeps what devices upload and downloads nothing itself, so every switch of the download policy is off.
        if (req.method === "GET" && path === "/api/media/policy") return json({ enabled: false, images: false, videos: false, other: false, maxMb: 0 });
        const directory = blobDirectory(owner);
        if (path.startsWith("/api/")) {
          const res = await pages(owner, req, url) ?? await hosted(owner, req, url);
          if (res) return res;
        }
        if (accountRoute) {
          if (req.method === "GET" && path === "/v1/account") return json({...accounts.info(owner),...billing.status(owner), user: users.profile(owner)});
          if (req.method === "POST" && path === "/v1/billing/checkout") return await billing.session(owner,"checkout",(await body(req)).plan);
          if (req.method === "POST" && path === "/v1/billing/portal") return await billing.session(owner,"portal");
          if ((req.method === "DELETE" && path === "/v1/account") || (req.method === "POST" && path === "/v1/password")) {
            const data = await body(req);
            if (path === "/v1/password") {
              await accounts.change(owner,data.password,data.newPassword);
              passwordChanged(owner);
            }
            else {
              if (users.isAdmin(owner) && users.users().filter((u) => u.role === "admin").length === 1 && users.userCount() > 1)
                throw new Failure(409, "Make someone else an admin before deleting the only admin account");
              await deleteAccount(owner, () => accounts.remove(owner, data.password, billing.close));
            }
            return new Response(null,{status:204,headers:signedOut(req)});
          }
        }
        if (safe && /^\/media\/[a-f0-9]{64}$/.test(path)) return await browserBlob(req, directory, path.slice(7));
        if (req.method === "GET") {
          const res = library.handle(owner, url);
          if (res) return res;
        }
        if (req.method === "POST" && path === "/web/logout") {
          endSession(key);
          return new Response(null, {status: 204, headers: {...signedOut(req), "Cache-Control": "no-store"}});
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
          endSession(key);
          return new Response(null, { status: 204 });
        }
        if (req.method === "POST" && path === "/v1/exchange") {
          const { cursor, changes } = await body(req);
          if (!Number.isSafeInteger(cursor) || cursor < 0 || !Array.isArray(changes) || changes.length > 256)
            bad("Invalid cursor or change batch");
          for (const c of changes) validate(c);
          return json(exchange.immediate(owner, cursor, changes));
        }
        throw new Failure(404, "Route unavailable");
      } catch (err) {
        if (err instanceof Failure || err instanceof WriteError) return json({ error: err.message }, err.status);
        console.error(err);
        return json({ error: "Request failed" }, 500);
      }
    },
  });
  if (!options.embedded) console.log("Bookmarkio sync listening at", server.url.href);
  // Only a server others can reach is worth finding.
  const announce = advertiser(server.port!, PROTOCOL);
  if (!/^(127\.|localhost$|\[?::1\]?$)/.test(options.hostname ?? "127.0.0.1")) void announce(users.serverName());

  return {
    server,
    url: server.url.href.replace(/\/$/, ""),
    db,
    collab,
    users,
    info: serverInfo,
    async stop() {
      for (const t of timers) clearInterval(t);
      collab.flush();
      await announce();
      await server.stop(true);
      db.close();
    },
  };
}
export type SyncServer = Awaited<ReturnType<typeof createSyncServer>>;
export { userId };
