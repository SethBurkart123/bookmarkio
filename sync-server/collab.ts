import type { Database } from "bun:sqlite";
import type { ServerWebSocket } from "bun";
import * as Y from "yjs";
import { docMarkdown, seedUpdate, setDocMarkdown } from "../src/collab/markdown";
import { Room, type Peer, type PresenceUser } from "../src/collab/room";
import { DocStore, fromBase64, toBase64 } from "../src/collab/store";
import { WriteError } from "./writes";

/** How long a page's room stays in memory after its last person leaves. */
const IDLE_MS = 30_000;
/** How long markdown (for search, excerpts, older apps) may trail the live document. */
const MARKDOWN_DELAY_MS = 800;
const LEGACY = "legacy";

/** link: the share link the person opened the page with, when that is what lets them in. */
export type CollabSocket = ServerWebSocket<{ key: string; owner: number; page: string; user: number; peer?: Peer; link?: string }>;
type Open = { room: Room; owner: number; page: string; idle?: Timer; markdown?: Timer };

/**
 * Pages' live documents on the sync server. A page is keyed by its owner and id: everyone editing it, from any
 * device or account with access, joins one room. Markdown stays a derived copy, written into the change log as the
 * page's `markdown:<relay>` text field, which older apps and every server read path already understand.
 */
export function collabService(
  db: Database,
  deps: {
    /** The page's markdown as the change log holds it, or undefined for a page that has none. */
    legacyText(owner: number, page: string): string | undefined;
    /** Writes markdown into the change log when it differs from what is there. */
    writeLegacy(owner: number, page: string, markdown: string): void;
  },
) {
  const store = new DocStore(db);
  const rooms = new Map<string, Open>();
  const keyOf = (owner: number, page: string) => `${owner}/${page}`;

  function open(owner: number, page: string): Open {
    const key = keyOf(owner, page);
    let entry = rooms.get(key);
    if (entry) {
      clearTimeout(entry.idle);
      return entry;
    }
    let doc = store.load(key);
    if (!doc) {
      // An existing page becomes a document the same way on every device and server, so their first states merge.
      doc = new Y.Doc({ gc: true });
      Y.applyUpdate(doc, seedUpdate(page, deps.legacyText(owner, page) ?? ""));
      store.save(key, doc);
    }
    const created: Open = {
      owner,
      page,
      room: new Room(doc, {
        update: (update, origin) => {
          store.append(key, update, doc);
          if (origin !== LEGACY) scheduleMarkdown(created);
        },
        empty: () => park(created),
      }),
    };
    rooms.set(key, created);
    return created;
  }

  function scheduleMarkdown(entry: Open) {
    clearTimeout(entry.markdown);
    entry.markdown = setTimeout(() => writeMarkdown(entry), MARKDOWN_DELAY_MS);
  }
  function writeMarkdown(entry: Open) {
    clearTimeout(entry.markdown);
    entry.markdown = undefined;
    try {
      deps.writeLegacy(entry.owner, entry.page, docMarkdown(entry.room.doc));
    } catch (e) {
      console.error("Writing a page's markdown failed:", e);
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
    if (entry.markdown) writeMarkdown(entry);
    store.compact(key, entry.room.doc);
    entry.room.destroy();
    rooms.delete(key);
  }

  const queued = new Set<string>();
  let draining: Timer | undefined;

  return {
    /** Live rooms, for tests and the admin view. */
    rooms,

    /**
     * A page's markdown changed in the change log by something other than this service: an older app's edit or the
     * hosted REST API. The document takes the new text, changing only what differs. Runs after the write's transaction.
     */
    legacyChanged(owner: number, page: string) {
      queued.add(keyOf(owner, page));
      draining ??= setTimeout(() => {
        draining = undefined;
        for (const key of [...queued]) {
          queued.delete(key);
          const [owner, page] = [Number(key.slice(0, key.indexOf("/"))), key.slice(key.indexOf("/") + 1)];
          if (!rooms.has(key) && !store.has(key)) continue; // its document is made from this text when first opened
          const entry = open(owner, page);
          const text = deps.legacyText(owner, page);
          if (text !== undefined && text !== docMarkdown(entry.room.doc)) setDocMarkdown(entry.room.doc, text, LEGACY);
          if (!entry.room.peers.size) park(entry);
        }
      }, 0);
    },

    /**
     * Background sync for a page nobody has open on that device: the client sends what it has and its state vector,
     * and gets back what it lacks. A client whose document was made on its own (seed) before it ever reached this
     * server is told to start from the server's copy when the two began from different text, so nothing doubles.
     */
    sync(owner: number, page: string, data: { update?: unknown; stateVector?: unknown; seed?: unknown }, canEdit: boolean) {
      let update: Uint8Array | undefined, vector: Uint8Array | undefined;
      try {
        update = data.update === undefined ? undefined : fromBase64(data.update);
        vector = data.stateVector === undefined ? undefined : fromBase64(data.stateVector);
      } catch {
        throw new WriteError(400, "Invalid document update");
      }
      if ((update?.byteLength ?? 0) > 32 * 1024 * 1024) throw new WriteError(413, "Document update exceeds 32 MiB");
      const entry = open(owner, page);
      const { doc } = entry.room;
      try {
        if (typeof data.seed === "number" && !Y.decodeStateVector(Y.encodeStateVector(doc)).has(data.seed))
          return { conflict: true, update: toBase64(Y.encodeStateAsUpdate(doc)), stateVector: toBase64(Y.encodeStateVector(doc)) };
        if (update && update.byteLength) {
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
        if (entry.markdown) writeMarkdown(entry); // a background sync is a natural moment for search to catch up
        return { conflict: false, update: toBase64(missing), stateVector: toBase64(Y.encodeStateVector(doc)) };
      } finally {
        if (!entry.room.peers.size) park(entry);
      }
    },

    markdown(owner: number, page: string) {
      const key = keyOf(owner, page);
      const live = rooms.get(key);
      if (live) return docMarkdown(live.room.doc);
      const doc = store.load(key);
      if (!doc) return;
      try {
        return docMarkdown(doc);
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
        const peer = ws.data.peer as Peer & { socket?: CollabSocket };
        peer.send = (data) => void ws.sendBinary(data);
        peer.socket = ws;
        entry.room.join(ws.data.peer!);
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
    socketData(owner: number, page: string, user: number, presence: PresenceUser, readOnly: boolean, link?: string) {
      const peer: Peer = { send() {}, readOnly, user: presence };
      return { key: keyOf(owner, page), owner, page, user, peer, link };
    },

    /** Closes user's connections to owner's page, after their access is removed. */
    revoke(owner: number, page: string, user: number) {
      const entry = rooms.get(keyOf(owner, page));
      if (!entry) return;
      for (const peer of [...entry.room.peers]) {
        const socket = (peer as Peer & { socket?: CollabSocket }).socket;
        if (socket?.data.user === user) socket.close(4403, "Access removed");
      }
    },

    /**
     * After sharing changes on owner's pages: closes every connection that lost its access, and every one that may no
     * longer edit but still could (it reconnects read-only). role answers for a page and a person as the server does.
     */
    recheck(owner: number, role: (page: string, user: number, link?: string) => "full" | "edit" | "comment" | "view" | null) {
      for (const entry of rooms.values()) {
        if (entry.owner !== owner) continue;
        for (const peer of [...entry.room.peers]) {
          const socket = (peer as Peer & { socket?: CollabSocket }).socket;
          if (!socket || socket.data.user === owner) continue;
          const now = role(socket.data.page, socket.data.user, socket.data.link);
          if (!now) socket.close(4403, "Access removed");
          else if (!peer.readOnly && now !== "edit" && now !== "full") socket.close(4409, "Now read only");
        }
      }
    },

    /** Drops an account's documents (account deletion). */
    forget(owner: number) {
      for (const [key, entry] of rooms) {
        if (entry.owner !== owner) continue;
        for (const peer of [...entry.room.peers]) (peer as Peer & { socket?: CollabSocket }).socket?.close(4410, "Account deleted");
        clearTimeout(entry.idle);
        clearTimeout(entry.markdown);
        entry.room.destroy();
        rooms.delete(key);
      }
      store.deletePrefix(`${owner}/`);
    },

    /** Writes pending markdown and compacts every open document, before the server stops. */
    flush() {
      for (const entry of rooms.values()) {
        if (entry.markdown) writeMarkdown(entry);
        store.compact(keyOf(entry.owner, entry.page), entry.room.doc);
      }
    },
  };
}
export type Collab = ReturnType<typeof collabService>;
