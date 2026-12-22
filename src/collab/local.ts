// Pages' live documents inside the desktop app. Editor windows connect here (loopback WebSocket, y-websocket
// protocol) whether or not a sync server is set up, so editing works offline and every save is a local write. When
// the app is signed in to a sync server, each open page's room keeps one more peer: a WebSocket up to that server,
// carrying edits and carets both ways. Pages nobody has open sync in the background over HTTP.
//
// The page's markdown in the pages table stays in step with its document by a three-way merge against the last text
// both agreed on (`base`), so an edit that arrives as markdown (an MCP tool, another device through an older server)
// and typing in the editor never erase each other.
import type { Database } from "bun:sqlite";
import type { ServerWebSocket } from "bun";
import * as Y from "yjs";
import { asDocument, docMarkdown, mergeDocument, mergeText, seedId, seedUpdate, setDocMarkdown } from "./markdown";
import { CLOSE } from "./close";
import { Room, type Peer, type PresenceUser } from "./room";
import { DocStore, fromBase64, toBase64 } from "./store";

const IDLE_MS = Number(process.env.BOOKMARKIO_COLLAB_IDLE_MS) || 30_000; // how long a page nobody has open stays loaded
const MARKDOWN_DELAY_MS = 300;
/** How long opening a page waits for the server's copy before making the document here. */
const FIRST_FETCH_MS = 3000;
const FROM_MARKDOWN = "markdown";
/** A document whose history began before this server knew it: the server takes it, or answers with a conflict. */
const UNKNOWN_LINEAGE = 0;

export type Remote = { url: string; token: string; binding: string };
/** A page in someone else's library that they shared: `<ownerUserId>/<pageId>`. It lives on the server; this app caches it. */
export const isShared = (page: string) => page.includes("/");
const address = (page: string) => page.split("/").map(encodeURIComponent).join("/");
export type LocalSocket = ServerWebSocket<{ page: string; peer?: Peer & { socket?: LocalSocket } }>;
type Upstream = { peer: Peer; socket?: WebSocket; retry?: Timer; attempts: number; closed: boolean; synced?: boolean };
type Open = { page: string; room: Room; idle?: Timer; markdown?: Timer; upstream?: Upstream };
type State = { seed: number | null; /** The text both this device and the server last agreed on, for merging a first state the server lacks. */ seedText: string | null; synced: string | null; dirty: number; base: string | null };
const status = (e: unknown) => (e as { status?: number }).status;
/** Two copies of a page that share an editor's history began as one document, so they merge without doubling. */
function sharesHistory(doc: Y.Doc, stateVector: Uint8Array) {
  const theirs = Y.decodeStateVector(stateVector);
  for (const client of Y.decodeStateVector(Y.encodeStateVector(doc)).keys()) if (theirs.has(client)) return true;
  return false;
}

export function localCollab(
  db: Database,
  deps: {
    /** Markdown with its posts named as every device knows them, which is how documents and all text here name them. */
    wire(markdown: string): string;
    /** The page's stored markdown, or undefined when there is no such page (or it is a folder). */
    pageMarkdown(page: string): string | undefined;
    /** Writes the document's markdown into the page, for search, excerpts and the rest of the app. */
    writeMarkdown(page: string, markdown: string): void;
    /** The page's text as this device last exchanged it with the sync server, when it knows. */
    syncedText(page: string): string | undefined;
    /** The sync server this app is signed in to, when it has page documents. */
    remote(): Remote | null;
    /** Who is typing here, until a sync server says. */
    me(): PresenceUser;
  },
) {
  db.exec("CREATE TABLE IF NOT EXISTS collab_local (page TEXT PRIMARY KEY, seed INTEGER, synced TEXT, dirty INTEGER NOT NULL DEFAULT 0)");
  for (const column of ["seedText", "base"])
    if (!db.query("SELECT 1 FROM pragma_table_info('collab_local') WHERE name=?").get(column)) db.exec(`ALTER TABLE collab_local ADD COLUMN ${column} TEXT`);
  const store = new DocStore(db);
  const rooms = new Map<string, Open>();
  const stateOf = (page: string): State => {
    const s = db.query<State, [string]>("SELECT seed,seedText,synced,dirty,base FROM collab_local WHERE page=?").get(page) ?? { seed: null, seedText: null, synced: null, dirty: 0, base: null };
    return { ...s, seedText: s.seedText && deps.wire(s.seedText), base: s.base && deps.wire(s.base) };
  };
  const mark = (page: string, values: Partial<State>) => {
    const s = { ...stateOf(page), ...values };
    db.query("INSERT OR REPLACE INTO collab_local (page,seed,seedText,synced,dirty,base) VALUES (?,?,?,?,?,?)").run(page, s.seed, s.seedText, s.synced, s.dirty, s.base);
  };
  const safeMarkdown = (doc: Y.Doc) => {
    try {
      return docMarkdown(doc);
    } catch (e) {
      console.warn("A page's document could not be written as markdown:", e);
    }
  };

  async function request(remote: Remote, page: string, body: unknown, ms = 30_000) {
    const res = await fetch(`${remote.url}/v1/docs/${address(page)}/sync`, {
      method: "POST",
      headers: { authorization: "Bearer " + remote.token, "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(ms),
    });
    if (!res.ok) throw Object.assign(new Error(`Document sync failed (${res.status})`), { status: res.status });
    return (await res.json()) as { conflict?: boolean; missing?: boolean; update: string; stateVector: string };
  }

  /** A page's document as stored, or the server's copy, or one made here from its markdown. Undefined for no page. */
  async function load(page: string): Promise<Y.Doc | undefined> {
    const stored = store.load(page);
    if (stored) return stored;
    const markdown = isShared(page) ? "" : deps.pageMarkdown(page);
    if (markdown === undefined) return;
    const remote = deps.remote();
    if (remote) {
      // Signed in: start from the server's document when it has one, so this device makes no first state of its own.
      try {
        const reply = await request(remote, page, { peek: true }, FIRST_FETCH_MS);
        if (!reply.missing) {
          const doc = new Y.Doc({ gc: true });
          Y.applyUpdate(doc, fromBase64(reply.update));
          if (store.has(page)) return (doc.destroy(), store.load(page)); // another load won meanwhile
          // Text edited here that the server hasn't seen yet (typed into a new page, an MCP edit) is merged in.
          const server = safeMarkdown(doc);
          const synced = deps.syncedText(page);
          if (!isShared(page) && server !== undefined && markdown !== server && synced !== markdown) setDocMarkdown(doc, mergeDocument(synced ?? server, server, markdown), FROM_MARKDOWN);
          store.save(page, doc);
          // The page's own text is what both last agreed on, so the server's newer text reaches the page, not the reverse.
          mark(page, { seed: null, seedText: null, synced: remote.binding, dirty: 0, base: markdown });
          return doc;
        }
      } catch {} // offline or slow: make it here
    }
    if (store.has(page)) return store.load(page);
    if (isShared(page)) return; // someone else's page opens from the server the first time
    const doc = new Y.Doc({ gc: true });
    Y.applyUpdate(doc, seedUpdate(page, markdown));
    store.save(page, doc);
    // If the server turns out to have its own first state, the two merge as text from what both last agreed on.
    mark(page, { seed: seedId(page, markdown), seedText: deps.syncedText(page) ?? markdown, synced: null, dirty: 1, base: markdown });
    return doc;
  }

  const loading = new Map<string, Promise<Open | undefined>>();
  function open(page: string): Promise<Open | undefined> {
    const live = rooms.get(page);
    if (live) {
      clearTimeout(live.idle);
      return Promise.resolve(live);
    }
    let pending = loading.get(page);
    if (pending) return pending;
    pending = (async () => {
      // A background sync of this page finishes first, so the room never starts from a copy that is being replaced.
      await syncing.get(page)?.catch(() => {});
      const doc = await load(page);
      if (!doc) return;
      if (rooms.has(page)) return (doc.destroy(), rooms.get(page));
      const entry = adopt(page, doc);
      reconcile(entry); // markdown written while no document was open
      return entry;
    })().finally(() => loading.delete(page));
    loading.set(page, pending);
    return pending;
  }

  function adopt(page: string, doc: Y.Doc): Open {
    const entry: Open = {
      page,
      room: new Room(doc, {
        update(update, origin) {
          store.append(page, update, doc);
          if (origin !== entry.upstream?.peer) mark(page, { dirty: 1 });
          if (origin !== FROM_MARKDOWN) {
            clearTimeout(entry.markdown);
            entry.markdown = setTimeout(() => reconcile(entry), MARKDOWN_DELAY_MS);
          }
        },
        background: (peer) => peer === entry.upstream?.peer,
        empty() {
          clearTimeout(entry.idle);
          entry.idle = setTimeout(() => close(entry), IDLE_MS);
        },
      }),
    };
    rooms.set(page, entry);
    return entry;
  }

  /** The document and the page's markdown, together again: each side's edits since `base`, merged. */
  function reconcile(entry: Open) {
    clearTimeout(entry.markdown);
    entry.markdown = undefined;
    if (isShared(entry.page)) return; // someone else's page: their library keeps its text
    const written = safeMarkdown(entry.room.doc);
    const page = deps.pageMarkdown(entry.page);
    if (written === undefined || page === undefined) return;
    const live = deps.wire(written); // a post just mentioned in an editor here still has this device's name
    const base = stateOf(entry.page).base ?? page;
    const merged = mergeDocument(base, live, page);
    if (merged !== written && asDocument(merged) !== written) setDocMarkdown(entry.room.doc, merged, FROM_MARKDOWN);
    if (merged !== page) deps.writeMarkdown(entry.page, merged);
    if (merged !== base) mark(entry.page, { base: merged });
  }

  function close(entry: Open) {
    if (rooms.get(entry.page) !== entry || [...entry.room.peers].some((p) => p !== entry.upstream?.peer)) return;
    disconnect(entry);
    if (entry.markdown) reconcile(entry);
    store.compact(entry.page, entry.room.doc);
    entry.room.destroy();
    rooms.delete(entry.page);
    if (stateOf(entry.page).dirty) void syncPage(entry.page).catch(() => {});
  }

  // The live link up to the sync server, kept while someone here has the page open.
  function connect(entry: Open) {
    const remote = deps.remote();
    if (!remote || entry.upstream) return;
    const up: Upstream = { peer: { send: (data) => up.socket?.readyState === WebSocket.OPEN && up.socket.send(data as Uint8Array<ArrayBuffer>) }, attempts: 0, closed: false };
    entry.upstream = up;
    const retry = () => {
      if (!up.closed) up.retry = setTimeout(dial, Math.min(30_000, 500 * 2 ** up.attempts++));
    };
    const dial = async () => {
      if (up.closed || rooms.get(entry.page) !== entry) return;
      try {
        // Settles a first state made here before the socket can carry it, so it never doubles the server's.
        if (stateOf(entry.page).synced !== remote.binding) await syncPage(entry.page);
      } catch (e) {
        if (status(e) === 403 || status(e) === 404) return; // a page this account may not write or open: stays local
        return retry();
      }
      if (up.closed || rooms.get(entry.page) !== entry) return;
      const socket = new WebSocket(`${remote.url.replace(/^http/, "ws")}/v1/collab/${address(entry.page)}`, {
        headers: { authorization: "Bearer " + remote.token },
      } as unknown as string[]);
      socket.binaryType = "arraybuffer";
      up.socket = socket;
      socket.onopen = () => {
        up.attempts = 0;
        entry.room.join(up.peer);
      };
      socket.onmessage = (event) => {
        try {
          entry.room.receive(up.peer, new Uint8Array(event.data as ArrayBuffer));
          if (!up.synced) {
            up.synced = true;
            mark(entry.page, { synced: remote.binding, seed: null, seedText: null });
          }
        } catch {
          socket.close();
        }
      };
      socket.onclose = (event) => {
        entry.room.leave(up.peer);
        up.socket = undefined;
        up.synced = false;
        if (event.code === CLOSE.signedOut) return; // the app's sign-in state handles it
        if (event.code === CLOSE.pageDeleted) return; // the page is gone there: nothing to come back to
        retry();
      };
    };
    void dial();
  }
  function disconnect(entry: Open) {
    const up = entry.upstream;
    if (!up) return;
    up.closed = true;
    clearTimeout(up.retry);
    up.socket?.close();
    entry.room.leave(up.peer);
    entry.upstream = undefined;
  }

  /** One HTTP exchange per page at a time: two at once could each make their own merge of a first state. */
  const syncing = new Map<string, Promise<void>>();
  function syncPage(page: string): Promise<void> {
    const before = syncing.get(page) ?? Promise.resolve();
    const run = before.catch(() => {}).then(() => syncOnce(page));
    syncing.set(page, run);
    void run.catch(() => {}).finally(() => syncing.get(page) === run && syncing.delete(page));
    return run;
  }

  /**
   * Exchanges one page's document with the sync server over HTTP: what each side lacks. A first state made on this
   * device that began from other text than the server's yields to the server's copy, with this device's edits since
   * its first state merged in as text, so neither side's edits are lost or doubled.
   */
  async function syncOnce(page: string): Promise<void> {
    const remote = deps.remote();
    if (!remote) return;
    const live = rooms.get(page);
    const doc = live?.room.doc ?? store.load(page);
    if (!doc) return;
    try {
      const local = stateOf(page);
      const first = local.synced !== remote.binding;
      const seed = first && local.seed !== null ? local.seed : undefined;
      const reply = await request(remote, page, {
        stateVector: toBase64(Y.encodeStateVector(doc)),
        ...(seed !== undefined ? { seed, update: toBase64(Y.encodeStateAsUpdate(doc)) } : {}),
      });
      if (rooms.get(page) !== live) return syncOnce(page); // a room opened or closed meanwhile: go again with it
      if (reply.conflict && sharesHistory(doc, fromBase64(reply.stateVector))) {
        // The same document by another road (this server at a new address, say): Yjs merges it as it is.
        mark(page, { seed: null, seedText: null, synced: remote.binding });
        return syncOnce(page);
      }
      if (reply.conflict) {
        const written = safeMarkdown(doc);
        const mine = written === undefined ? undefined : deps.wire(written);
        const fresh = new Y.Doc({ gc: true });
        Y.applyUpdate(fresh, fromBase64(reply.update));
        const theirs = safeMarkdown(fresh);
        if (mine !== undefined && theirs !== undefined && mine !== theirs) setDocMarkdown(fresh, mergeText(local.seedText === null ? theirs : asDocument(local.seedText), mine, theirs));
        store.save(page, fresh);
        mark(page, { seed: null, seedText: null, synced: remote.binding, dirty: 1 });
        if (live) {
          // Open editors hold the old first state: they start again from this one.
          rooms.delete(page);
          disconnect(live);
          for (const peer of live.room.peers) (peer as Peer & { socket?: LocalSocket }).socket?.close(CLOSE.reload, "Page updated");
          live.room.destroy();
        }
        fresh.destroy();
        return syncOnce(page);
      }
      Y.applyUpdate(doc, fromBase64(reply.update), live?.upstream?.peer ?? "server");
      const missing = Y.encodeStateAsUpdate(doc, fromBase64(reply.stateVector));
      const dirtyBefore = stateOf(page).dirty;
      if (missing.byteLength > 2 && seed === undefined) await request(remote, page, { update: toBase64(missing) });
      if (!live) {
        if (rooms.has(page)) return syncOnce(page); // opened meanwhile: the room's copy is the one to keep
        store.save(page, doc);
        const entry = adopt(page, doc); // reconcile with the page's markdown, then let it go
        reconcile(entry);
        close(entry);
      }
      // Edits made during the exchange keep the page dirty for the next one.
      mark(page, { synced: remote.binding, seed: null, seedText: null, ...(stateOf(page).dirty === dirtyBefore ? { dirty: 0 } : {}) });
    } finally {
      if (!live && !rooms.has(page)) doc.destroy();
    }
  }

  return {
    rooms,
    /** Before Bun upgrades an editor's socket: the page's room is ready, or there is no such page. */
    async prepare(page: string) {
      return !!(await open(page));
    },
    websocket: {
      maxPayloadLength: 16 * 1024 * 1024,
      idleTimeout: 0,
      open(ws: LocalSocket) {
        const entry = rooms.get(ws.data.page);
        if (!entry) return ws.close(CLOSE.reload, "Page closed");
        clearTimeout(entry.idle);
        // Who is typing here, read on each presence update, so a new name or colour shows at once.
        const peer = { send: (data: Uint8Array) => void ws.sendBinary(data), get user() { return deps.me(); }, socket: ws };
        ws.data.peer = peer;
        entry.room.join(peer);
        connect(entry);
      },
      message(ws: LocalSocket, message: string | Buffer) {
        const entry = rooms.get(ws.data.page);
        if (!entry || typeof message === "string" || !ws.data.peer) return ws.close(1003, "Binary messages only");
        try {
          entry.room.receive(ws.data.peer, new Uint8Array(message));
        } catch {
          ws.close(1007, "Invalid message");
        }
      },
      close(ws: LocalSocket) {
        if (ws.data.peer) rooms.get(ws.data.page)?.room.leave(ws.data.peer);
      },
    },

    /** The page's markdown changed outside its document (an MCP tool, another device through an older server): merge. */
    async markdownChanged(page: string) {
      if (!store.has(page) && !rooms.has(page)) return;
      const entry = await open(page);
      if (!entry) return;
      reconcile(entry);
      if (![...entry.room.peers].some((p) => p !== entry.upstream?.peer)) {
        clearTimeout(entry.idle);
        entry.idle = setTimeout(() => close(entry), IDLE_MS);
      }
    },

    /** The page was deleted here or elsewhere: its document goes too. */
    forget(page: string) {
      const live = rooms.get(page);
      if (live) {
        disconnect(live);
        for (const peer of live.room.peers) (peer as Peer & { socket?: LocalSocket }).socket?.close(1000, "Page deleted");
        live.room.destroy();
        rooms.delete(page);
      }
      store.delete(page);
      db.query("DELETE FROM collab_local WHERE page=?").run(page);
    },

    /** Pages whose documents may hold edits the server lacks, plus any named. Run after each change-log exchange. */
    async syncDocuments(changed: Iterable<string> = []) {
      const remote = deps.remote();
      if (!remote) return;
      const pages = new Set(
        db.query<{ page: string }, [string]>("SELECT page FROM collab_local WHERE dirty=1 OR synced IS NOT ?").all(remote.binding).map((r) => r.page),
      );
      for (const page of changed) if (store.has(page)) pages.add(page);
      for (const page of pages) {
        if (rooms.get(page)?.upstream?.socket?.readyState === WebSocket.OPEN) continue; // live already
        try {
          await syncPage(page);
        } catch (e) {
          const code = status(e);
          if (code && code >= 400 && code < 500) continue; // this page only (no access, viewer's edits): the rest go on
          throw e;
        }
      }
    },

    /**
     * The app signed in to another server or account: every document here goes to it as history it hasn't seen. The
     * server takes a page it has no document for, and merges by text one it has.
     */
    rebind() {
      for (const { page } of db.query<{ page: string }, []>("SELECT page FROM collab_local").all()) {
        // Merged against what this device last exchanged, so edits not sent yet survive; with no such text, this copy wins.
        mark(page, { synced: null, seed: UNKNOWN_LINEAGE, seedText: deps.syncedText(page) ?? null, dirty: 1 });
      }
    },

    /** The app signed in, out or to another server: live links follow. */
    remoteChanged() {
      for (const entry of rooms.values()) {
        disconnect(entry);
        if ([...entry.room.peers].length) connect(entry);
      }
    },

    /** Has this page a document on this device? */
    has: (page: string) => store.has(page) || rooms.has(page),

    flush() {
      for (const entry of rooms.values()) {
        if (entry.markdown) reconcile(entry);
        store.compact(entry.page, entry.room.doc);
      }
    },
  };
}
export type LocalCollab = ReturnType<typeof localCollab>;
