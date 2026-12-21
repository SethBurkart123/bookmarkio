import { createHash, randomBytes, randomInt } from "node:crypto";
import type { Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { Account, PairedBrowser, Plugin } from "../contracts";
import { fileItem } from "../ingest";
import { fileHandoff, merge } from "../links";
import { capturePlugins, loadPlugins } from "../plugins";
import { body, type Deps } from "../server/index";
import { db, emit, store, subscribe } from "../store";
import { buildCapture } from "./build";
import { CAPTURE_RUNTIME, type CaptureSpec, type SavedGroup } from "./types";

// A token is 256 random bits, so a plain SHA-256 of it is as hard to reverse as the token is to guess.
db.run("CREATE TABLE IF NOT EXISTS capture_browsers (id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, doc TEXT NOT NULL)");
db.run("CREATE TABLE IF NOT EXISTS capture_records (id TEXT PRIMARY KEY, at INTEGER NOT NULL)");

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/** The pinned id of the Chrome Web Store build (extension/wxt.config.ts); a loopback request from it pairs without a code. */
export const EXTENSION_ORIGIN = "chrome-extension://dihoimbggeggklbfncdidllenhhdlkhj";

const CODE_MS = 10 * 60_000;
const CODE_TRIES = 5;
const MAX_RECORD = 2 * 1024 * 1024;
const MAX_BATCH = 100;
const KEEP_RECORD_IDS_MS = 14 * 24 * 60 * 60_000;

let code: { value: string; expires: number; tries: number } | undefined;

/** A fresh 6-digit code for pairing a browser with this backend; it lasts ten minutes and five wrong tries. */
function pairingCode() {
  code = { value: String(randomInt(0, 1_000_000)).padStart(6, "0"), expires: Date.now() + CODE_MS, tries: 0 };
  return { code: code.value, expiresAt: new Date(code.expires).toISOString() };
}

function takeCode(given: string) {
  if (!code || Date.now() > code.expires) return false;
  if (given.replace(/\D/g, "") === code.value) {
    code = undefined;
    return true;
  }
  if (++code.tries >= CODE_TRIES) code = undefined;
  return false;
}

function browsers(): PairedBrowser[] {
  return db.query<{ doc: string }, []>("SELECT doc FROM capture_browsers ORDER BY id").all().map((r) => JSON.parse(r.doc));
}

function pair(name: string): { token: string; browser: PairedBrowser } {
  const token = `bmc_${randomBytes(32).toString("base64url")}`;
  const browser: PairedBrowser = { id: crypto.randomUUID(), name, pairedAt: new Date().toISOString() };
  db.query("INSERT INTO capture_browsers (id, hash, doc) VALUES (?, ?, ?)").run(browser.id, hash(token), JSON.stringify(browser));
  return { token, browser };
}

/** The paired browser a request's bearer token belongs to, if any. */
export function pairedBrowser(c: Context): PairedBrowser | undefined {
  const token = c.req.header("authorization")?.match(/^Bearer (bmc_[\w-]{20,})$/)?.[1];
  if (!token) return;
  const row = db.query<{ doc: string }, [string]>("SELECT doc FROM capture_browsers WHERE hash = ?").get(hash(token));
  return row ? JSON.parse(row.doc) : undefined;
}

function touch(b: PairedBrowser) {
  if (b.lastSeenAt && Date.now() - Date.parse(b.lastSeenAt) < 60_000) return;
  db.query("UPDATE capture_browsers SET doc = ? WHERE id = ?").run(JSON.stringify({ ...b, lastSeenAt: new Date().toISOString() }), b.id);
}

function requireBrowser(c: Context) {
  const b = pairedBrowser(c);
  if (!b) throw new HTTPException(401, { message: "Pair this browser with Bookmarkio first" });
  touch(b);
  return b;
}

/** Routes a paired browser's token reaches: capture, plus the saver's own few. Anything else still needs the app's own origin. */
export function browserRoute(method: string, path: string) {
  return (
    (method === "GET" && ["/api/facets", "/api/bookmarks", "/api/capture/scripts"].includes(path)) ||
    (method === "GET" && /^\/api\/capture\/scripts\/[a-z0-9-]+$/.test(path)) ||
    (method === "POST" && ["/api/bookmarks", "/api/capture/records"].includes(path)) ||
    (method === "POST" && /^\/api\/bookmarks\/[^/]+\/clips$/.test(path)) ||
    (method === "PATCH" && /^\/api\/bookmarks\/[^/]+$/.test(path))
  );
}

// ---- records ----

const Text = (max: number) => z.string().max(max);
const Author = z.object({ name: Text(300), handle: Text(300).optional(), avatar: Text(4000).optional(), url: Text(4000).optional(), verified: z.boolean().optional() });
const Attachment = z.object({
  type: z.enum(["image", "video", "audio", "other"]), url: Text(8000), width: z.number().optional(), height: z.number().optional(),
  alt: Text(5000).optional(), poster: Text(8000).optional(), duration: z.number().optional(),
});
const Item = z.object({
  externalId: Text(500).min(1), url: Text(8000), text: Text(500_000), title: Text(2000).optional(), author: Text(500).optional(),
  creator: Author.optional(), site: z.object({ name: Text(300), icon: Text(4000).optional() }).optional(),
  createdAt: Text(64).optional(), savedAt: Text(64).optional(), attachments: z.array(Attachment).max(200).optional(),
  meta: z.record(z.string(), z.unknown()).optional(), partial: z.literal(true).optional(),
});
const Handoff = z.object({ handoff: z.literal(true), url: Text(8000), title: Text(2000).optional(), savedAt: Text(64).optional() });
const Who = z.object({ handle: Text(300).min(1), name: Text(300).optional(), avatar: Text(4000).optional() });
const RecordSchema = z.object({
  id: Text(100).min(8), plugin: Text(80).regex(/^[a-z0-9-]+$/), at: Text(64), who: Who.optional(), session: Text(80).optional(),
  kind: z.enum(["save", "unsave", "identify", "update"]), feed: Text(300).optional(),
  item: Item.optional(), handoff: Handoff.optional(), externalId: Text(500).optional(),
});

const norm = (handle?: string) => handle?.replace(/^@/, "").toLowerCase();

type Target = { account: Account } | { wait: string };

/** A missing identity belongs to this paired browser, never to its last signed-in user. */
function accountFor(plugin: Plugin<any>, spec: CaptureSpec<any>, record: z.infer<typeof RecordSchema>, browser?: string): Target {
  const { who, session } = record;
  const accounts = store.accounts().filter((a) => a.plugin === plugin.id);
  const profile = browser && `capture-browser-${browser}-${plugin.id}`;
  const pending = accounts.find(a => a.capture === "only" && a.profile === profile && !a.identity);
  const identity = who && { name: who.name ?? who.handle, handle: who.handle, avatar: who.avatar };
  if (who) {
    const known = accounts.find(a => norm(a.identity?.handle) === norm(who.handle));
    if (known) return { account: known };
    if (pending && session && session === pending.captureSession)
      return { account: store.updateAccount(pending.id, { identity, profile: `capture-${pending.id}`, captureSession: undefined }) };
  } else if (!browser) {
    return accounts.length === 1 ? { account: accounts[0]! } : { wait: "Missing paired browser" };
  } else if (pending) {
    // Once multiple pages have filed here, a single sign-in cannot identify the whole bucket.
    if (record.kind === "save" && pending.captureSession && session !== pending.captureSession)
      return { account: store.updateAccount(pending.id, { captureSession: undefined }) };
    return { account: pending };
  }
  let id = plugin.id;
  for (let n = 2; store.account(id); n++) id = `${plugin.id}-${n}`;
  const account: Account = {
    id, plugin: plugin.id, profile: identity ? `capture-${id}` : profile!, captureSession: identity ? undefined : session, status: "idle", enabled: true, uid: crypto.randomUUID(),
    capture: "only", identity, feeds: spec.feeds,
  };
  store.saveAccount(account);
  return { account };
}

// Reuse the account snapshot across tabs until library data or feed definitions change.
const indexes = new Map<string, SavedGroup[]>();
subscribe(e => {
  if (e.type === "bookmark" || e.type === "account.deleted" || e.type === "plugins") indexes.clear();
});

/** Include items filed by this account even when another account owns the bookmark. */
function savedIndex(account: Account, spec: CaptureSpec<any>): SavedGroup[] {
  const existing = indexes.get(account.id);
  if (existing) return existing;
  const groups = new Map<string, SavedGroup>();
  const rows = db.query<{ id: string; partial: number; collections: string }, [string, string]>(`
    SELECT b.doc->>'$.externalId' AS id,
      CASE WHEN b.doc->>'$.meta.captureStub' THEN 2 ELSE coalesce(b.doc->>'$.partial', 0) END AS partial,
      json_group_array(DISTINCT m.collection) AS collections
    FROM memberships m JOIN bookmarks b ON b.id = m.bookmark
    WHERE m.account = ? AND b.plugin = ? GROUP BY b.id`).all(account.id, account.plugin);
  for (const row of rows) {
    const key = row.partial + row.collections;
    let group = groups.get(key);
    if (!group) {
      const feeds = (JSON.parse(row.collections) as string[]).flatMap(name => {
        const feed = spec.feeds.find(f => name === f.name || (f.lists && name.startsWith(f.name + " › ")));
        return feed ? [name === feed.name ? feed.id : feed.id + "/" + name.slice(feed.name.length + 3)] : [];
      });
      group = { feeds, partial: !!row.partial, stub: row.partial === 2, ids: [] };
      groups.set(key, group);
    }
    group.ids.push(row.id);
  }
  const index = [...groups.values()];
  indexes.set(account.id, index);
  return index;
}

type Outcome = { id: string; ok: true; bookmark?: string; savedIndex?: SavedGroup[] } | { id: string; ok: false; retry: boolean; error: string };

async function fileRecord(deps: Deps, record: z.infer<typeof RecordSchema>, plugins: Map<string, { plugin: Plugin<any>; capture: CaptureSpec<any> }>, browser?: string): Promise<Outcome> {
  const fail = (error: string, retry = false): Outcome => ({ id: record.id, ok: false, retry, error });
  const found = plugins.get(record.plugin);
  if (!found) return fail(`${record.plugin} has no browser capture`);
  const { plugin, capture } = found;
  if (record.kind === "identify" && !record.who && !browser) return fail("identify without who");
  if (!record.who && record.kind !== "save" && browser && !store.accounts().some(a => a.profile === `capture-browser-${browser}-${plugin.id}`))
    return { id: record.id, ok: true, savedIndex: [] };
  const target = accountFor(plugin, capture, record, browser);
  if ("wait" in target) return fail(target.wait, true);
  const { account } = target;
  if (record.kind === "identify") {
    return { id: record.id, ok: true, savedIndex: savedIndex(account, capture) };
  }
  if (record.kind === "update") {
    const item = record.item;
    if (!item || item.meta?.captureStub) return fail("Missing captured post");
    const stored = store.bookmark(`${account.id}:${item.externalId}`) ?? store.claimed(plugin.id, item.externalId);
    if (stored && stored.accountId !== account.id && !store.memberships(stored.id).some(m => m.account === account.id))
      return { id: record.id, ok: true };
    if (stored?.plugin === plugin.id && stored.externalId === item.externalId) {
      // A compact feed card must not erase details already captured on the post page.
      if (!capture.reconcile && item.partial && !stored.meta.captureStub &&
        (!stored.partial || stored.attachments.length > (item.attachments?.length ?? 0) || stored.text.length > item.text.length))
        return { id: record.id, ok: true };
      const fresh = capture.reconcile?.(stored, item) ?? item;
      if (fresh === stored) return { id: record.id, ok: true };
      const updated = merge(stored, fresh, plugin);
      if (plugin.enrich) updated.meta.passiveCapture = true;
      if (JSON.stringify(updated) !== JSON.stringify(stored)) {
        store.saveBookmark(updated);
        if (updated.text !== stored.text || updated.title !== stored.title || updated.author !== stored.author || stored.meta.captureStub) void deps.index.upsert(updated).catch(() => {});
      }
    }
    return { id: record.id, ok: true };
  }
  const feed = capture.feeds.find(f => f.id === record.feed || (f.lists && record.feed?.startsWith(f.id + "/")));
  if (!feed) return fail(`${plugin.name} has no feed ${record.feed}`);
  const list = record.feed?.slice(feed.id.length + 1).trim();
  const collection = list ? feed.name + " › " + list : feed.name;
  if (account.feedsOff?.includes(feed.id)) return { id: record.id, ok: true };

  if (record.kind === "unsave") {
    const externalId = record.externalId ?? record.item?.externalId;
    if (!externalId) return fail("unsave without externalId");
    const b = store.bookmark(`${account.id}:${externalId}`) ?? store.claimed(plugin.id, externalId);
    if (!b) return { id: record.id, ok: true };
    // The bookmark stays (tags, notes, saved media); only this feed lets go of it.
    db.query("DELETE FROM memberships WHERE bookmark = ? AND account = ? AND collection = ?").run(b.id, account.id, collection);
    if (b.accountId === account.id && b.collections.includes(collection)) store.saveBookmark({ ...b, collections: b.collections.filter((c) => c !== collection) });
    else emit({ type: "bookmark", id: b.id, accountId: account.id });
    return { id: record.id, ok: true, bookmark: b.id };
  }

  if (record.handoff) {
    const { bookmark, fresh } = await fileHandoff(record.handoff, account, collection, await loadPlugins(), false);
    if (fresh) void deps.index.upsert(bookmark).catch(() => {});
    return { id: record.id, ok: true, bookmark: bookmark.id };
  }
  if (!record.item) return fail("save without item or handoff");
  const savedAt = Number.isFinite(Date.parse(record.at)) ? new Date(record.at).toISOString() : new Date().toISOString();
  if (plugin.enrich) record.item.meta = { ...record.item.meta, passiveCapture: true };
  const filed = await fileItem(account, collection, record.item, { claimsLinks: !!(plugin.match || plugin.read), savedAt, plugin });
  if ("bookmark" in filed) void deps.index.upsert(filed.bookmark).catch(() => {});
  return { id: record.id, ok: true, bookmark: "bookmark" in filed && !filed.bookmark.meta.captureStub ? filed.bookmark.id : undefined };
}

/** Files a paired browser's records; a record id seen before is acknowledged again without filing twice. */
export async function fileRecords(deps: Deps, records: unknown[], browser?: string): Promise<Outcome[]> {
  const plugins = new Map((await capturePlugins()).map((p) => [p.plugin.id, p]));
  const out: Outcome[] = [];
  db.query("DELETE FROM capture_records WHERE at < ?").run(Date.now() - KEEP_RECORD_IDS_MS);
  for (const raw of records) {
    const id = typeof (raw as { id?: unknown })?.id === "string" ? (raw as { id: string }).id : "";
    if (JSON.stringify(raw).length > MAX_RECORD) {
      out.push({ id, ok: false, retry: false, error: "record over 2 MB" });
      continue;
    }
    const parsed = RecordSchema.safeParse(raw);
    if (!parsed.success) {
      out.push({ id, ok: false, retry: false, error: z.prettifyError(parsed.error) });
      continue;
    }
    if (db.query("SELECT 1 FROM capture_records WHERE id = ?").get(parsed.data.id)) {
      out.push({ id, ok: true });
      continue;
    }
    try {
      const result = await fileRecord(deps, parsed.data, plugins, browser);
      if (result.ok) db.query("INSERT OR IGNORE INTO capture_records VALUES (?, ?)").run(parsed.data.id, Date.now());
      out.push(result);
    } catch (e) {
      out.push({ id, ok: false, retry: true, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

// ---- routes ----

export function routes(app: Hono, deps: Deps) {
  /**
   * Pairs a browser: the pinned extension on this computer needs no code; any other (Firefox, Edge, a remote backend) gives the
   * 6-digit code from Settings. The token reaches only browserRoute's routes.
   */
  app.post("/api/capture/pair", async (c) => {
    const { name, code: given } = await body(c, z.object({ name: z.string().trim().min(1).max(80), code: z.string().max(20).optional() }));
    const host = c.req.header("host") ?? "";
    const local = /^(127\.0\.0\.1|localhost):\d+$/.test(host) && c.req.header("origin") === EXTENSION_ORIGIN && !c.req.header("x-bookmarkio-listener");
    if (!(given ? takeCode(given) : local)) throw new HTTPException(403, { message: given ? "That code is wrong or has expired" : "Enter the pairing code from Bookmarkio's settings" });
    const { token, browser } = pair(name);
    return c.json({ token, browser });
  });

  app.post("/api/capture/code", (c) => c.json(pairingCode()));
  app.get("/api/capture/listen", (c) => c.json({ listen: listenAddress() }));
  app.put("/api/capture/listen", async (c) => {
    const { listen } = await body(c, z.object({ listen: z.string().trim().regex(/^(\[[0-9a-f:]+\]|[\w.-]+):\d{1,5}$/i, "Use host:port, like 0.0.0.0:4748").nullable() }));
    const previous = store.setting<string | null | undefined>("captureListen", undefined);
    store.setSetting("captureListen", listen);
    const failed = restartListener?.();
    if (failed) {
      // Put back what was there, an unset setting included, so the environment's address still applies.
      if (previous === undefined) store.deleteSetting("captureListen");
      else store.setSetting("captureListen", previous);
      restartListener?.();
      throw new HTTPException(400, { message: failed });
    }
    return c.json({ listen: listenAddress() });
  });
  app.get("/api/capture/browsers", (c) => c.json(browsers()));
  app.delete("/api/capture/browsers/:id", (c) => {
    db.query("DELETE FROM capture_browsers WHERE id = ?").run(c.req.param("id"));
    return c.json({ ok: true });
  });

  /** What to register: each plugin with a capture export, its sites, feeds and the version of its bundle. */
  app.get("/api/capture/scripts", async (c) => {
    requireBrowser(c);
    const plugins = [];
    for (const { plugin, capture, file, hash } of await capturePlugins()) {
      // The hash is the built code's, so after a backend update a change to the SDK or a helper the plugin imports reaches browsers too.
      const code = await buildCapture(file, hash).catch((e) => void console.warn(`${plugin.name} capture did not build:`, e));
      if (!code) continue;
      plugins.push({
        id: plugin.id, name: plugin.name, site: plugin.site, hash: String(Bun.hash(code)), runtime: CAPTURE_RUNTIME,
        matches: capture.matches, feeds: capture.feeds, backfill: capture.backfill,
      });
    }
    return c.json({ plugins });
  });

  app.get("/api/capture/scripts/:id", async (c) => {
    requireBrowser(c);
    const found = (await capturePlugins()).find((p) => p.plugin.id === c.req.param("id"));
    if (!found) throw new HTTPException(404, { message: "No such capture plugin" });
    const code = await buildCapture(found.file, found.hash).catch((e) => {
      throw new HTTPException(500, { message: `${found.plugin.name} capture did not build: ${e instanceof Error ? e.message : e}` });
    });
    return c.body(code, 200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
  });

  app.post("/api/capture/records", async (c) => {
    const browser = requireBrowser(c);
    const { records } = await body(c, z.object({ records: z.array(z.unknown()).max(MAX_BATCH) }));
    const results = await fileRecords(deps, records, browser.id);
    if (results.some(r => r.ok && r.savedIndex?.length) && c.req.header("accept-encoding")?.includes("gzip"))
      return new Response(Bun.gzipSync(JSON.stringify({ results })), { headers: { "Content-Type": "application/json", "Content-Encoding": "gzip" } });
    return c.json({ results });
  });
}

/** Restarts the listener on the current setting; returns why it couldn't bind, if it couldn't. */
let restartListener: (() => string | undefined) | undefined;

/** The address the listener for other computers binds, e.g. "0.0.0.0:4748". The environment's applies until it is set here; null is off. */
const listenAddress = () => {
  const stored = store.setting<string | null | undefined>("captureListen", undefined);
  return stored === undefined ? (process.env.BOOKMARKIO_CAPTURE_LISTEN ?? null) : stored;
};

/**
 * capture.listen ("0.0.0.0:4748"): a second listener for browsers on other computers. It serves only pairing by code and the
 * routes a paired browser's token reaches, and hands each to the app as a loopback request. Restarts when the setting changes.
 */
export function listen(app: Hono, port: () => number) {
  let server: ReturnType<typeof Bun.serve> | undefined;
  const start = (): string | undefined => {
    server?.stop(true);
    server = undefined;
    const parsed = listenAddress()?.match(/^\[?([^\]]*?)\]?:(\d{1,5})$/);
    if (!parsed) return;
    const [, hostname = "0.0.0.0", portText = ""] = parsed;
    try {
      server = Bun.serve({
        hostname,
        port: Number(portText),
        fetch(req) {
          const url = new URL(req.url);
          const allowed = (req.method === "POST" && url.pathname === "/api/capture/pair") || browserRoute(req.method, url.pathname);
          if (!allowed) return Response.json({ error: "Not found" }, { status: 404 });
          const headers = new Headers(req.headers);
          headers.set("host", `127.0.0.1:${port()}`);
          headers.set("x-bookmarkio-listener", "1");
          return app.fetch(new Request(`http://127.0.0.1:${port()}${url.pathname}${url.search}`, { method: req.method, headers, body: req.body }));
        },
      });
      console.log(`Listening for browsers on ${hostname}:${server.port} (pairing by code only)`);
    } catch (e) {
      const why = `Could not listen for browsers on ${hostname}:${portText}: ${e instanceof Error ? e.message : e}`;
      console.warn(why);
      return why;
    }
  };
  start();
  restartListener = start;
  return () => {
    restartListener = undefined;
    server?.stop(true);
  };
}
