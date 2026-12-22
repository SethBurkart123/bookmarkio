// A page's live document in the editor: a Yjs doc kept in step with the app's server over a WebSocket (y-websocket
// protocol), and who else is in it. On the desktop the server is the app's own; it relays to a sync server.
import * as encoding from "lib0/encoding";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { writeSyncStep1 } from "y-protocols/sync";
import { WebsocketProvider, messageSync } from "y-websocket";
import * as Y from "yjs";
import { CLOSE } from "../../src/collab/close.ts";
import { api } from "../api.ts";
import { runtime } from "../runtime.ts";
import { dropKept, keepDocument, readKept } from "./kept-docs.ts";

export type Person = { id: string; name: string; color: string };
export type Live = { page: string; doc: Y.Doc; provider: WebsocketProvider; me: Person; typing(): void };
/** Someone else in the page: one per window, so the same account on two devices shows twice. */
export type Presence = { clientId: number; user: Person; typing: boolean; active: boolean };
const TYPING_MS = 2500;
const fallback: Person = { id: "local", name: "You", color: "#2563eb" };

let me: Person | undefined;
const listeners = new Set<() => void>();
/** The signed-in person's name and colour, as others see them. */
export function useMe(): Person {
  const value = useSyncExternalStore(
    (fn) => (listeners.add(fn), () => listeners.delete(fn)),
    () => me ?? fallback,
  );
  useEffect(() => {
    if (!me) void refreshMe();
  }, []);
  return value;
}
export async function refreshMe() {
  try {
    const next = await api("GET /api/me");
    me = { id: next.id, name: next.name, color: next.color };
    listeners.forEach((fn) => fn());
  } catch {}
}

/**
 * Edits typed while the connection is down live only in this window's document until it reconnects. A page closed in
 * that state keeps its document here, still reconnecting, until the server has its edits; opening the page again picks
 * it back up. Leaving the app meanwhile asks first.
 */
type Open = Live & { unsent: () => boolean; settle: () => Promise<void>; keep: () => Promise<void>; destroy: () => void };
const lingering = new Map<string, Open>();
const unsentAnywhere = () => [...lingering.values()].some((l) => l.unsent()) || [...current].some((l) => l.unsent());
const current = new Set<Open>();
if (typeof window !== "undefined")
  window.addEventListener("beforeunload", (event) => {
    if (unsentAnywhere()) event.preventDefault();
  });

function openLive(page: string, person: Person): Open {
  const kept = lingering.get(page);
  if (kept) {
    lingering.delete(page);
    return kept;
  }
  const doc = new Y.Doc();
  const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/collab`;
  // In the web app, a reconnect after another tab signs in as someone else is refused, so this page's edits never land in their library.
  const params: Record<string, string> = runtime.hosted && runtime.email ? { account: runtime.email } : {};
  const provider = new WebsocketProvider(url, encodeURIComponent(page), doc, {
    connect: false,
    disableBc: true,
    maxBackoffTime: 5000,
    params,
    // A 44xx close is final to y-websocket, but a changed role is only had by connecting again.
    shouldReconnect: ({ code }) => code === CLOSE.accessChanged || code < 4400 || code >= 4500,
  });
  let unsent = false; // typed while disconnected: only a reconnect takes it to the server
  let edits = 0, confirmed = 0; // edits made here, and how many of them the server has answered for
  let destroyed = false;
  let timer: ReturnType<typeof setTimeout>;
  const keep = () => {
    clearTimeout(timer);
    return keepDocument(page, doc, () => edits > confirmed).catch(() => {}); // a full disk: the page still works while it's open
  };
  doc.on("update", (_: Uint8Array, origin: unknown) => {
    if (origin !== provider && origin !== readKept) {
      edits++;
      if (!(provider.wsconnected && provider.synced)) unsent = true;
    }
    clearTimeout(timer);
    timer = setTimeout(keep, 500);
  });
  provider.on("sync", (synced: boolean) => {
    if (synced) unsent = false; // a reconnect's sync carries everything the server lacks
  });
  // This device's copy shows first (and offline, all there is), then the server's edits join it.
  void readKept(page).then((kept) => {
    if (destroyed) return;
    if (kept) Y.applyUpdate(doc, kept.state, readKept);
    if (kept?.unsent) (unsent = true), edits++;
    provider.connect();
  });
  const synced = () =>
    new Promise<void>((resolve) => {
      const on = (ok: boolean) => ok && (provider.off("sync", on), resolve());
      provider.on("sync", on);
    });
  let last = 0;
  return {
    page,
    doc,
    provider,
    me: person,
    unsent: () => unsent,
    /** Resolves once the server has every edit: it reads in order, so its answer to a question asked now comes after them. */
    async settle() {
      const upTo = edits;
      if (upTo === confirmed) return;
      if (!provider.synced) await synced();
      const answered = synced();
      provider.synced = false;
      provider.ws?.send(
        encoding.encode((e) => {
          encoding.writeVarUint(e, messageSync);
          writeSyncStep1(e, doc);
        }),
      );
      await answered;
      confirmed = upTo;
    },
    keep,
    destroy() {
      destroyed = true;
      clearTimeout(timer);
      provider.destroy();
      doc.destroy();
    },
    typing() {
      const now = Date.now();
      if (now - last < 1000) return;
      last = now;
      provider.awareness.setLocalStateField("typing", now);
    },
  };
}

function release(live: Open, replaced: boolean) {
  if (replaced || !live.unsent()) return live.destroy();
  // Not on the server yet: keep reconnecting without showing this person in the page, then let it go.
  live.provider.awareness.setLocalState(null);
  lingering.set(live.page, live);
  const synced = (ok: boolean) => {
    if (!ok || lingering.get(live.page) !== live) return;
    live.provider.off("sync", synced);
    lingering.delete(live.page);
    live.destroy();
  };
  live.provider.on("sync", synced);
}

/** Before this window goes: every open page's edits reach the server, or after a few seconds without it, are kept on this device. */
export async function settleLive() {
  await Promise.all(
    [...current, ...lingering.values()].map(async (live) => {
      await Promise.race([live.settle(), new Promise((r) => setTimeout(r, 4000))]);
      await live.keep();
    }),
  );
}

/** Opens page's live document while the component is mounted; a new one when the server asks the editor to start over. */
export function useLive(page: string | undefined): Live | undefined {
  const person = useMe();
  const [generation, setGeneration] = useState(0);
  const live = useMemo(() => (page ? openLive(page, person) : undefined), [page, generation]);

  useEffect(() => {
    if (!live) return;
    current.add(live);
    let replaced = false;
    const closed = (event: CloseEvent | null) => {
      if (event?.code !== CLOSE.pageDeleted && event?.code !== CLOSE.reload) return;
      void dropKept(live.page);
      if (event.code === CLOSE.pageDeleted) return live.provider.disconnect(); // the page is gone: nothing to come back to
      replaced = true;
      live.provider.disconnect(); // this copy is replaced: no reconnecting it
      setGeneration((n) => n + 1);
    };
    live.provider.on("connection-close", closed);
    return () => {
      current.delete(live);
      live.provider.off("connection-close", closed);
      release(live, replaced);
    };
  }, [live]);

  useEffect(() => {
    live?.provider.awareness.setLocalStateField("user", person);
  }, [live, person.name, person.color]);

  return live && { ...live, me: person };
}

/** Everyone else with the page open, newest arrival last; typing while their last keystroke is recent. */
export function usePresence(live: Live | undefined): Presence[] {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!live) return;
    const changed = () => tick((n) => n + 1);
    live.provider.awareness.on("change", changed);
    // "typing" ends by time, not by a message.
    const timer = setInterval(changed, 1000);
    return () => {
      live.provider.awareness.off("change", changed);
      clearInterval(timer);
    };
  }, [live]);
  if (!live) return [];
  const now = Date.now();
  const mine = live.provider.awareness.clientID;
  return [...live.provider.awareness.getStates().entries()]
    .filter(([id, s]) => id !== mine && s.user?.name)
    .map(([clientId, s]) => ({ clientId, user: s.user as Person, typing: typeof s.typing === "number" && now - s.typing < TYPING_MS, active: !!s.cursor }));
}

/** Initials for an avatar: "Ada Lovelace" is AL, "grace" is G. */
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0]!.toUpperCase())
    .join("") || "?";

/** Another person's caret: a thin line in their colour, with their name on a tab that fades once they stop moving. */
export function caret(user: Record<string, unknown>) {
  const el = document.createElement("span");
  el.className = "live-caret";
  el.style.setProperty("--person", String(user.color ?? fallback.color));
  const tag = el.appendChild(document.createElement("span"));
  tag.className = "live-caret-tag";
  const label = tag.appendChild(document.createElement("span"));
  label.className = "live-caret-label";
  label.textContent = String(user.name ?? "Someone");
  return el;
}

export function selection(user: Record<string, unknown>) {
  return { nodeName: "span", class: "live-selection", style: `--person: ${String(user.color ?? fallback.color)}` };
}
