// One page's live document and who is in it, speaking the y-websocket protocol: sync step 1/2 and updates (Yjs), and
// awareness (carets, names, colours, typing). The same room serves the sync server's WebSocket clients and, in the
// desktop app, the editor windows plus the connection up to a sync server, which is just one more peer.
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, modifyAwarenessUpdate, removeAwarenessStates } from "y-protocols/awareness";
import * as sync from "y-protocols/sync";
import * as Y from "yjs";

export const MESSAGE_SYNC = 0;
export const MESSAGE_AWARENESS = 1;
export const MESSAGE_QUERY_AWARENESS = 3;
/** Bigger messages close the connection: an update this size is a paste no page needs, or an attack. */
export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;

export type PresenceUser = { id: string; name: string; color: string };
export interface Peer {
  send(data: Uint8Array): void;
  /** May read and watch, not write: its updates are dropped. */
  readOnly?: boolean;
  /** The signed-in person this peer is: their awareness `user` is replaced with this, so nobody can wear another name. */
  user?: PresenceUser;
}

export class Room {
  readonly awareness: Awareness;
  readonly peers = new Set<Peer>();
  private clients = new Map<Peer, Set<number>>();

  constructor(
    readonly doc: Y.Doc,
    private hooks: {
      update?(update: Uint8Array, origin: unknown): void;
      /** Nobody is left but background peers (a relay up to a server, which stays while anyone is here). */
      empty?(): void;
      background?(peer: Peer): boolean;
    } = {},
  ) {
    this.awareness = new Awareness(doc);
    this.awareness.setLocalState(null); // the room itself is nobody
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      const message = encoding.encode((e) => {
        encoding.writeVarUint(e, MESSAGE_SYNC);
        sync.writeUpdate(e, update);
      });
      for (const peer of this.peers) if (peer !== origin) this.safeSend(peer, message);
      this.hooks.update?.(update, origin);
    });
    this.awareness.on("update", ({ added, updated, removed }: Record<"added" | "updated" | "removed", number[]>, origin: unknown) => {
      const changed = [...added, ...updated, ...removed];
      if (origin && this.clients.has(origin as Peer)) {
        const mine = this.clients.get(origin as Peer)!;
        for (const id of [...added, ...updated]) mine.add(id);
        for (const id of removed) mine.delete(id);
      }
      const message = encoding.encode((e) => {
        encoding.writeVarUint(e, MESSAGE_AWARENESS);
        encoding.writeVarUint8Array(e, encodeAwarenessUpdate(this.awareness, changed));
      });
      for (const peer of this.peers) if (peer !== origin) this.safeSend(peer, message);
    });
  }

  private safeSend(peer: Peer, data: Uint8Array) {
    try {
      peer.send(data);
    } catch {
      this.leave(peer);
    }
  }

  /** Starts the exchange: our state vector (the peer answers with what we lack) and who is here. */
  join(peer: Peer) {
    this.peers.add(peer);
    this.clients.set(peer, new Set());
    peer.send(
      encoding.encode((e) => {
        encoding.writeVarUint(e, MESSAGE_SYNC);
        sync.writeSyncStep1(e, this.doc);
      }),
    );
    const states = [...this.awareness.getStates().keys()];
    if (states.length)
      peer.send(
        encoding.encode((e) => {
          encoding.writeVarUint(e, MESSAGE_AWARENESS);
          encoding.writeVarUint8Array(e, encodeAwarenessUpdate(this.awareness, states));
        }),
      );
  }

  /** Handles one message from peer. Throws on a malformed one; the caller closes that connection. */
  receive(peer: Peer, data: Uint8Array) {
    if (data.byteLength > MAX_MESSAGE_BYTES) throw new Error("Message too large");
    const decoder = decoding.createDecoder(data);
    const type = decoding.readVarUint(decoder);
    if (type === MESSAGE_SYNC) {
      const kind = decoding.readVarUint(decoder);
      if (kind === sync.messageYjsSyncStep1) {
        const reply = encoding.createEncoder();
        encoding.writeVarUint(reply, MESSAGE_SYNC);
        sync.writeSyncStep2(reply, this.doc, decoding.readVarUint8Array(decoder));
        peer.send(encoding.toUint8Array(reply));
      } else if (kind === sync.messageYjsSyncStep2 || kind === sync.messageYjsUpdate) {
        const update = decoding.readVarUint8Array(decoder);
        if (!peer.readOnly) Y.applyUpdate(this.doc, update, peer);
      } else throw new Error("Unknown sync message");
    } else if (type === MESSAGE_AWARENESS) {
      let update = decoding.readVarUint8Array(decoder);
      const user = peer.user;
      if (user) update = modifyAwarenessUpdate(update, (state: Record<string, unknown> | null) => (state ? { ...state, user } : state));
      applyAwarenessUpdate(this.awareness, update, peer);
    } else if (type === MESSAGE_QUERY_AWARENESS) {
      peer.send(
        encoding.encode((e) => {
          encoding.writeVarUint(e, MESSAGE_AWARENESS);
          encoding.writeVarUint8Array(e, encodeAwarenessUpdate(this.awareness, [...this.awareness.getStates().keys()]));
        }),
      );
    }
  }

  /** Forgets peer and the carets it brought, for everyone else. */
  leave(peer: Peer) {
    if (!this.peers.delete(peer)) return;
    const ids = [...(this.clients.get(peer) ?? [])];
    this.clients.delete(peer);
    if (ids.length) removeAwarenessStates(this.awareness, ids, null);
    if (!this.hooks.background?.(peer) && [...this.peers].every((p) => this.hooks.background?.(p))) this.hooks.empty?.();
  }

  destroy() {
    this.awareness.destroy();
    this.doc.destroy();
  }
}
