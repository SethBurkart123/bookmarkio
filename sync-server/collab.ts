import type { Database } from "bun:sqlite";
import type { ServerWebSocket } from "bun";
import * as Y from "yjs";
import { docMarkdown, mergeText, seedId, seedUpdate, setDocMarkdown } from "../src/collab/markdown";
import { CLOSE } from "../src/collab/close";
import { Room, type Peer, type PresenceUser } from "../src/collab/room";
import { DocStore, fromBase64, toBase64 } from "../src/collab/store";
import { canEdit, type ShareRole } from "../src/contracts";
import { WriteError } from "./writes";

/** How long a page's room stays in memory after its last person leaves. */
const IDLE_MS = 30_000;
/** How long markdown (for search, excerpts, older apps) may trail the live document. */
const MARKDOWN_DELAY_MS = 800;
const LEGACY = "legacy";

/** Who opened a socket: an account and its sign-in, a page's link, or both. */
export type SocketViewer = { user?: number; session?: string; link?: string };
export type SocketData = SocketViewer & { key: string; owner: number; page: string; peer?: Peer & { socket?: CollabSocket } };
export type CollabSocket = ServerWebSocket<SocketData>;
type Open = {
  room: Room;
  owner: number;
  page: string;
  /** The document as markdown when it last agreed with the change log, whose own text may be spaced differently. */
  agreed?: string;
  idle?: Timer;
  markdown?: Timer;
};

/**
 * Pages' live documents on the sync server. A page is keyed by its owner and id: everyone editing it, from any
 * device or account with access, joins one room. Markdown stays a copy, kept in the change log as the page's
 * `markdown:<relay>` text field, which older apps and every server read path already understand. The two are kept
 * together by a three-way merge against the last text they agreed on, so an edit on either side never erases one
 * on the other.
 */
export function collabService(
  db: Database,
  deps: {
    /** The page's markdown as the change log holds it, or undefined for a page that has none (or no longer exists). */
    legacyText(owner: number, page: string): string | undefined;
    /** Writes markdown into the change log (a no-op for a deleted page). */
    writeLegacy(owner: number, page: string, markdown: string): void;
  },
) {
  const store = new DocStore(db);
  db.exec("CREATE TABLE IF NOT EXISTS collab_bridge (key TEXT PRIMARY KEY, base TEXT NOT NULL)");
  const baseOf = (key: string) => db.query<{ base: string }, [string]>("SELECT base FROM collab_bridge WHERE key=?").get(key)?.base;
  const setBase = (key: string, base: string) => db.query("INSERT OR REPLACE INTO collab_bridge VALUES (?,?)").run(key, base);
  const rooms = new Map<string, Open>();
  const keyOf = (owner: number, page: string) => `${owner}/${page}`;

  /** A page's room: its stored document, or a first state made from the change log's text the same way everywhere. */
  function open(owner: number, page: string, first?: Uint8Array): Open {
    const key = keyOf(owner, page);
    let entry = rooms.get(key);
    if (entry) {
      clearTimeout(entry.idle);
      return entry;
    }
    let doc = store.load(key);
    let untexted = false;
    if (!doc) {
      doc = new Y.Doc({ gc: true });
      const legacy = deps.legacyText(owner, page);
      // A device's own first state is taken as it is; otherwise the page's text becomes one, as every device makes it.
      Y.applyUpdate(doc, first ?? seedUpdate(page, legacy ?? ""));
      store.save(key, doc);
      setBase(key, legacy ?? safeMarkdown(doc) ?? "");
      untexted = legacy === undefined;
    }
    const created: Open = {
      owner,
      page,
      agreed: first ? undefined : safeMarkdown(doc),
      room: new Room(doc, {
        update: (update, origin) => {
          store.append(key, update, doc);
          if (origin !== LEGACY) scheduleMarkdown(created);
        },
        empty: () => park(created),
      }),
    };
    rooms.set(key, created);
    if (first || untexted) reconcile(created); // the change log gets this page's text now, not at its first edit
    return created;
  }

  function safeMarkdown(doc: Y.Doc) {
    try {
      return docMarkdown(doc);
    } catch (e) {
      console.error("A page's document could not be written as markdown:", e);
    }
  }

  function scheduleMarkdown(entry: Open) {
    clearTimeout(entry.markdown);
    entry.markdown = setTimeout(() => reconcile(entry), MARKDOWN_DELAY_MS);
  }

  /** Brings the document and the change log's text together: each side's edits since they last agreed, merged. */
  function reconcile(entry: Open) {
    clearTimeout(entry.markdown);
    entry.markdown = undefined;
    const key = keyOf(entry.owner, entry.page);
    const live = safeMarkdown(entry.room.doc);
    if (live === undefined) return;
    const legacy = deps.legacyText(entry.owner, entry.page);
    // Nothing was written, only something like the empty line the editor keeps after a table: not an edit.
    if (live === entry.agreed && legacy === baseOf(key)) return;
    const base = baseOf(key) ?? legacy ?? live;
    const merged = mergeText(base, live, legacy ?? base);
    try {
      if (merged !== live) setDocMarkdown(entry.room.doc, merged, LEGACY);
      if (merged !== legacy) deps.writeLegacy(entry.owner, entry.page, merged);
      setBase(key, merged);
      entry.agreed = merged === live ? live : safeMarkdown(entry.room.doc);
    } catch (e) {
      console.error("Bringing a page's text together failed:", e);
    }
  }

  /** Unloads a room nobody is in, after a while: someone often comes straight back. */
  function park(entry: Open) {
    clearTimeout(entry.idle);
    entry.idle = setTimeout(() => close(entry), IDLE_MS);
  }
  function close(entry: Open) {
    const key = keyOf(entry.owner, entry.page);
    if (rooms.get(key) !== entry || entry.room.peers.size) return;
    if (entry.markdown) reconcile(entry);
    store.compact(key, entry.room.doc);
    entry.room.destroy();
    rooms.delete(key);
  }

  const sockets = (where: (data: SocketData) => boolean) => {
    const found: CollabSocket[] = [];
    for (const entry of rooms.values())
      for (const peer of entry.room.peers) {
        const socket = (peer as SocketData["peer"])?.socket;
        if (socket && where(socket.data)) found.push(socket);
      }
    return found;
  };

  const queued = new Set<string>();
  let draining: Timer | undefined;

  return {
    /** Live rooms, for tests and the admin view. */
    rooms,

    /**
     * A page's markdown changed in the change log by something other than this service: an older app's edit or the
     * hosted REST API. The document takes that edit, merged with anything typed since. Runs after the write's transaction.
     */
    legacyChanged(owner: number, page: string) {
      queued.add(keyOf(owner, page));
      draining ??= setTimeout(() => {
        draining = undefined;
        for (const key of [...queued]) {
          queued.delete(key);
          const slash = key.indexOf("/");
          const [owner, page] = [Number(key.slice(0, slash)), key.slice(slash + 1)];
          if (!rooms.has(key) && !store.has(key)) continue; // its document is made from this text when first opened
          const entry = open(owner, page);
          reconcile(entry);
          if (!entry.room.peers.size) park(entry);
        }
      }, 0);
    },

    /**
     * Background sync for a page nobody has open on that device: the client sends what it has and its state vector,
     * and gets back what it lacks. `seed` is the id of a first state the device made itself: the server takes that
     * state when it has no document yet, and otherwise answers `conflict` unless its document began from the same
     * one, so the device can merge by text instead of doubling the page. `peek` asks for the document only if there
     * is one.
     */
    sync(owner: number, page: string, data: { update?: unknown; stateVector?: unknown; seed?: unknown; peek?: unknown }, canEdit: boolean) {
      let update: Uint8Array | undefined, vector: Uint8Array | undefined;
      try {
        update = data.update === undefined ? undefined : fromBase64(data.update);
        vector = data.stateVector === undefined ? undefined : fromBase64(data.stateVector);
      } catch {
        throw new WriteError(400, "Invalid document update");
      }
      if ((update?.byteLength ?? 0) > 32 * 1024 * 1024) throw new WriteError(413, "Document update exceeds 32 MiB");
      const key = keyOf(owner, page);
      const exists = rooms.has(key) || store.has(key);
      if (!exists && data.peek === true) return { missing: true };
      let first: Uint8Array | undefined;
      // A device's own first state is taken only when it began from the text the server has (or the server has none):
      // otherwise the server's text may hold edits the device never saw, so the device gets a conflict and merges by text.
      const text = exists ? undefined : deps.legacyText(owner, page);
      if (!exists && typeof data.seed === "number" && update?.byteLength && (text === undefined || data.seed === seedId(page, text))) {
        if (!canEdit) throw new WriteError(403, "You can view this page but not edit it");
        try {
          const check = new Y.Doc();
          Y.applyUpdate(check, update);
          check.destroy();
        } catch {
          throw new WriteError(400, "Invalid document update");
        }
        first = update;
      }
      const entry = open(owner, page, first);
      const { doc } = entry.room;
      try {
        if (!first && typeof data.seed === "number" && !Y.decodeStateVector(Y.encodeStateVector(doc)).has(data.seed))
          return { conflict: true, update: toBase64(Y.encodeStateAsUpdate(doc)), stateVector: toBase64(Y.encodeStateVector(doc)) };
        if (!first && update && update.byteLength > 2) {
          if (!canEdit) throw new WriteError(403, "You can view this page but not edit it");
          try {
            Y.applyUpdate(doc, update, "http");
          } catch {
            throw new WriteError(400, "Invalid document update");
          }
        }
        let missing: Uint8Array;
        try {
          missing = Y.encodeStateAsUpdate(doc, vector);
        } catch {
          throw new WriteError(400, "Invalid state vector");
        }
        if (entry.markdown) reconcile(entry); // a background sync is a natural moment for search to catch up
        return { conflict: false, update: toBase64(missing), stateVector: toBase64(Y.encodeStateVector(doc)) };
      } finally {
        if (!entry.room.peers.size) park(entry);
      }
    },

    markdown(owner: number, page: string) {
      const key = keyOf(owner, page);
      const live = rooms.get(key);
      if (live) return safeMarkdown(live.room.doc);
      const doc = store.load(key);
      if (!doc) return;
      try {
        return safeMarkdown(doc);
      } finally {
        doc.destroy();
      }
    },

    websocket: {
      maxPayloadLength: 16 * 1024 * 1024,
      idleTimeout: 120,
      sendPings: true,
      open(ws: CollabSocket) {
        const entry = open(ws.data.owner, ws.data.page);
        const peer = ws.data.peer!;
        peer.send = (data) => void ws.sendBinary(data);
        peer.socket = ws;
        entry.room.join(peer);
      },
      message(ws: CollabSocket, message: string | Buffer) {
        const entry = rooms.get(ws.data.key);
        if (!entry || typeof message === "string") return ws.close(1003, "Binary y-websocket messages only");
        try {
          entry.room.receive(ws.data.peer!, new Uint8Array(message));
        } catch {
          ws.close(1007, "Invalid message");
        }
      },
      close(ws: CollabSocket) {
        rooms.get(ws.data.key)?.room.leave(ws.data.peer!);
      },
    },

    /** What Bun's upgrade needs to put this person in this page's room. */
    socketData(owner: number, page: string, viewer: SocketViewer, presence: PresenceUser, readOnly: boolean): SocketData {
      return { ...viewer, key: keyOf(owner, page), owner, page, peer: { send() {}, readOnly, user: presence } };
    },

    /** This person changed their name or colour: their open pages show the new one from their next presence update. */
    renamed(user: number, presence: PresenceUser) {
      for (const socket of sockets((d) => d.user === user)) if (socket.data.peer) socket.data.peer.user = presence;
    },

    /** The page was deleted: everyone in it is let go. Its document stays, in case the page comes back. */
    deleted(owner: number, page: string) {
      for (const socket of sockets((d) => d.owner === owner && d.page === page)) socket.close(CLOSE.pageDeleted, "Page deleted");
    },
    /** Closes every live connection made with these sign-ins, or by this person, after a sign-out or a deleted account. */
    signOut(where: { sessions?: Set<string>; user?: number }) {
      for (const socket of sockets((d) => (d.user !== undefined && d.user === where.user) || (d.session !== undefined && !!where.sessions?.has(d.session)))) socket.close(CLOSE.signedOut, "Signed out");
    },

    /**
     * Closes every connection among these whose access changed, so it reconnects with what it has now (or can't). role
     * answers for a connection as the server does.
     */
    recheck(where: (data: SocketData) => boolean, role: (data: SocketData) => ShareRole | null) {
      for (const socket of sockets(where)) {
        const now = role(socket.data);
        if (!now || canEdit(now) === !!socket.data.peer?.readOnly) socket.close(CLOSE.accessChanged, "Access changed");
      }
    },

    /** Drops an account's documents (account deletion) and its connections everywhere. */
    forget(owner: number) {
      this.signOut({ user: owner });
      for (const [key, entry] of rooms) {
        if (entry.owner !== owner) continue;
        for (const peer of [...entry.room.peers]) (peer as SocketData["peer"])?.socket?.close(CLOSE.accountDeleted, "Account deleted");
        clearTimeout(entry.idle);
        clearTimeout(entry.markdown);
        entry.room.destroy();
        rooms.delete(key);
      }
      store.deletePrefix(`${owner}/`);
      db.query("DELETE FROM collab_bridge WHERE substr(key,1,?)=?").run(`${owner}/`.length, `${owner}/`);
    },

    /** Writes pending markdown and compacts every open document, before the server stops. */
    flush() {
      for (const entry of rooms.values()) {
        if (entry.markdown) reconcile(entry);
        store.compact(keyOf(entry.owner, entry.page), entry.room.doc);
      }
    },
  };
}
export type Collab = ReturnType<typeof collabService>;
