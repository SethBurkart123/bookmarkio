// Pages' live documents inside the desktop app. Editor windows connect here (loopback WebSocket, y-websocket
// protocol) whether or not a sync server is set up, so editing works offline and every save is a local write. When
// the app is signed in to a sync server, each open page's room keeps one more peer: a WebSocket up to that server,
// carrying edits and carets both ways. Pages nobody has open sync in the background over HTTP.
import type { Database } from "bun:sqlite";
import type { ServerWebSocket } from "bun";
import * as Y from "yjs";
import { docMarkdown, seedUpdate, setDocMarkdown } from "./markdown";
import { Room, type Peer, type PresenceUser } from "./room";
import { DocStore, fromBase64, toBase64 } from "./store";

const IDLE_MS = 30_000;
const MARKDOWN_DELAY_MS = 300;
const FROM_MARKDOWN = "markdown";
export const RELOAD = 4409; // the editor must start over from the room's document

export type Remote = { url: string; token: string; binding: string };
/** A page in someone else's library that they shared: `<ownerUserId>/<pageId>`. It lives on the server; this app caches it. */
export const isShared = (page: string) => page.includes("/");
const address = (page: string) => page.split("/").map(encodeURIComponent).join("/");
export type LocalSocket = ServerWebSocket<{ page: string; peer?: Peer & { socket?: LocalSocket } }>;
type Upstream = { peer: Peer; socket?: WebSocket; retry?: Timer; attempts: number; closed: boolean; synced?: boolean };
type Open = { page: string; room: Room; idle?: Timer; markdown?: Timer; upstream?: Upstream };

export function localCollab(
  db: Database,
  deps: {
    /** The page's stored markdown, or undefined when there is no such page (or it is a folder). */
    pageMarkdown(page: string): string | undefined;
    /** Writes the document's markdown into the page, for search, excerpts and the rest of the app. */
    writeMarkdown(page: string, markdown: string): void;
    /** The sync server this app is signed in to, when it has page documents. */
    remote(): Remote | null;
    /** Who is typing here, until a sync server says. */
    me(): PresenceUser;
  },
) {
  db.exec("CREATE TABLE IF NOT EXISTS collab_local (page TEXT PRIMARY KEY, seed INTEGER, synced TEXT, dirty INTEGER NOT NULL DEFAULT 0)");
  const store = new DocStore(db);
  const rooms = new Map<string, Open>();
  const state = db.query<{ seed: number | null; synced: string | null; dirty: number }, [string]>("SELECT seed,synced,dirty FROM collab_local WHERE page=?");
  const mark = (page: string, values: { seed?: number | null; synced?: string | null; dirty?: number }) => {
    const now = state.get(page) ?? { seed: null, synced: null, dirty: 0 };
    db.query("INSERT OR REPLACE INTO collab_local VALUES (?,?,?,?)").run(page, values.seed !== undefined ? values.seed : now.seed, values.synced !== undefined ? values.synced : now.synced, values.dirty ?? now.dirty);
  };

  async function request(remote: Remote, page: string, body: unknown) {
    const res = await fetch(`${remote.url}/v1/docs/${address(page)}/sync`, {
      method: "POST",
      headers: { authorization: "Bearer " + remote.token, "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw Object.assign(new Error(`Document sync failed (${res.status})`), { status: res.status });
    return (await res.json()) as { conflict: boolean; update: string; stateVector: string };
  }

  /** A page's document as stored, or from the server, or made here from its markdown. Undefined for no page. */
  async function load(page: string): Promise<Y.Doc | undefined> {
    const stored = store.load(page);
    if (stored) return stored;
    const markdown = isShared(page) ? "" : deps.pageMarkdown(page);
    if (markdown === undefined) return;
    const remote = deps.remote();
    if (remote) {
      // Signed in: start from the server's document, so this device never makes a first state of its own to reconcile.
      try {
        const { update } = await request(remote, page, {});
        const doc = new Y.Doc({ gc: true });
        Y.applyUpdate(doc, fromBase64(update));
        if (store.has(page)) return (doc.destroy(), store.load(page)); // another load won meanwhile
        store.save(page, doc);
        mark(page, { seed: null, synced: remote.binding, dirty: 0 });
        return doc;
      } catch {} // offline or slow: make it here
    }
    if (isShared(page)) return; // someone else's page opens from the server the first time
    if (store.has(page)) return store.load(page);
    const doc = new Y.Doc({ gc: true });
    const seed = seedUpdate(page, markdown);
    Y.applyUpdate(doc, seed);
    store.save(page, doc);
    mark(page, { seed: Bun.hash.murmur32v3(JSON.stringify(["page-seed", page, markdown])) || 1, synced: null, dirty: 1 });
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
    pending = load(page)
      .then((doc) => {
        if (!doc) return;
        if (rooms.has(page)) return (doc.destroy(), rooms.get(page));
        return adopt(page, doc);
      })
      .finally(() => loading.delete(page));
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
            entry.markdown = setTimeout(() => writeMarkdown(entry), MARKDOWN_DELAY_MS);
          }
        },
        empty() {
          clearTimeout(entry.idle);
          entry.idle = setTimeout(() => close(entry), IDLE_MS);
        },
      }),
    };
    rooms.set(page, entry);
    return entry;
  }

  function writeMarkdown(entry: Open) {
    clearTimeout(entry.markdown);
    entry.markdown = undefined;
    if (isShared(entry.page)) return; // someone else's page: their library keeps its text
    const markdown = docMarkdown(entry.room.doc);
    if (markdown !== deps.pageMarkdown(entry.page)) deps.writeMarkdown(entry.page, markdown);
  }

  function close(entry: Open) {
    if (rooms.get(entry.page) !== entry || [...entry.room.peers].some((p) => p !== entry.upstream?.peer)) return;
    disconnect(entry);
    if (entry.markdown) writeMarkdown(entry);
    store.compact(entry.page, entry.room.doc);
    entry.room.destroy();
    rooms.delete(entry.page);
    if (state.get(entry.page)?.dirty) void syncPage(entry.page).catch(() => {});
  }

  // The live link up to the sync server, kept while someone here has the page open.
  function connect(entry: Open) {
    const remote = deps.remote();
    if (!remote || entry.upstream) return;
    const up: Upstream = { peer: { send: (data) => up.socket?.readyState === WebSocket.OPEN && up.socket.send(data as Uint8Array<ArrayBuffer>) }, attempts: 0, closed: false };
    entry.upstream = up;
    const dial = async () => {
      if (up.closed || rooms.get(entry.page) !== entry) return;
      try {
        // Settles a first state made here before the socket can carry it, so it never doubles the server's.
        if (state.get(entry.page)?.synced !== remote.binding) await syncPage(entry.page);
      } catch {
        if (!up.closed) up.retry = setTimeout(dial, Math.min(30_000, 500 * 2 ** up.attempts++));
        return;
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
            mark(entry.page, { synced: remote.binding, seed: null });
          }
        } catch {
          socket.close();
        }
      };
      socket.onclose = () => {
        entry.room.leave(up.peer);
        up.socket = undefined;
        if (up.closed) return;
        up.retry = setTimeout(dial, Math.min(30_000, 500 * 2 ** up.attempts++));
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

  /**
   * Exchanges one page's document with the sync server over HTTP: what each side lacks. A first state made on this
   * device that began from other text than the server's yields to the server's, with this device's text reapplied
   * as an edit (that page's offline edits win over the server's, once, rather than doubling it).
   */
  async function syncPage(page: string) {
    const remote = deps.remote();
    if (!remote) return;
    const live = rooms.get(page);
    const doc = live?.room.doc ?? store.load(page);
    if (!doc) return;
    try {
      const local = state.get(page);
      const first = local?.synced !== remote.binding;
      const reply = await request(remote, page, { stateVector: toBase64(Y.encodeStateVector(doc)), seed: first && local?.seed ? local.seed : undefined });
      if (reply.conflict) {
        const mine = docMarkdown(doc);
        const fresh = new Y.Doc({ gc: true });
        Y.applyUpdate(fresh, fromBase64(reply.update));
        if (mine !== docMarkdown(fresh)) setDocMarkdown(fresh, mine);
        store.save(page, fresh);
        mark(page, { seed: null, synced: remote.binding, dirty: 1 });
        if (live) {
          // Open editors hold the old first state: they start again from this one.
          rooms.delete(page);
          disconnect(live);
          for (const peer of live.room.peers) (peer as Peer & { socket?: LocalSocket }).socket?.close(RELOAD, "Page updated");
          live.room.destroy();
        } else doc.destroy();
        fresh.destroy();
        return syncPage(page);
      }
      Y.applyUpdate(doc, fromBase64(reply.update), live?.upstream?.peer ?? "server");
      const missing = Y.encodeStateAsUpdate(doc, fromBase64(reply.stateVector));
      if (missing.byteLength > 2) await request(remote, page, { update: toBase64(missing) });
      if (!live) {
        store.save(page, doc);
        const markdown = docMarkdown(doc);
        if (markdown !== deps.pageMarkdown(page)) deps.writeMarkdown(page, markdown);
      }
      mark(page, { synced: remote.binding, dirty: 0, ...(first ? { seed: null } : {}) });
    } finally {
      if (!live) doc.destroy();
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
        if (!entry) return ws.close(RELOAD, "Page closed");
        const peer = { send: (data: Uint8Array) => void ws.sendBinary(data), user: deps.me(), socket: ws };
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

    /** An edit that arrives as markdown (MCP tools, an import): the document changes only where the text differs. */
    async applyMarkdown(page: string, markdown: string) {
      const entry = await open(page);
      if (!entry) return;
      if (docMarkdown(entry.room.doc) !== markdown) setDocMarkdown(entry.room.doc, markdown, FROM_MARKDOWN);
      if (!entry.room.peers.size) {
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
      const pages = new Set(db.query<{ page: string }, []>("SELECT page FROM collab_local WHERE dirty=1").all().map((r) => r.page));
      for (const page of changed) if (store.has(page)) pages.add(page);
      for (const page of pages) {
        if (rooms.get(page)?.upstream?.socket?.readyState === WebSocket.OPEN) continue; // live already
        try {
          await syncPage(page);
        } catch (e) {
          if ((e as { status?: number }).status === 404) continue; // not on the server yet: the next pass sends it
          throw e;
        }
      }
    },

    /** The app signed in, out or to another server: live links follow. */
    remoteChanged() {
      for (const entry of rooms.values()) {
        disconnect(entry);
        if (entry.room.peers.size) connect(entry);
      }
    },

    /** Has this page a document on this device? */
    has: (page: string) => store.has(page),

    flush() {
      for (const entry of rooms.values()) {
        if (entry.markdown) writeMarkdown(entry);
        store.compact(entry.page, entry.room.doc);
      }
    },
  };
}
export type LocalCollab = ReturnType<typeof localCollab>;
