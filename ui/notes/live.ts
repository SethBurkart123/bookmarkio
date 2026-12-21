// A page's live document in the editor: a Yjs doc kept in step with the app's server over a WebSocket (y-websocket
// protocol), and who else is in it. On the desktop the server is the app's own; it relays to a sync server.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { WebsocketProvider } from "y-websocket";
import * as Y from "yjs";
import { api } from "../api.ts";

export type Person = { id: string; name: string; color: string };
export type Live = { page: string; doc: Y.Doc; provider: WebsocketProvider; me: Person; typing(): void };
/** Someone else in the page: one per window, so the same account on two devices shows twice. */
export type Presence = { clientId: number; user: Person; typing: boolean; active: boolean };
const RELOAD = 4409;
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

/** Opens page's live document while the component is mounted; a new one when the server asks the editor to start over. */
export function useLive(page: string | undefined): Live | undefined {
  const person = useMe();
  const [generation, setGeneration] = useState(0);
  const live = useMemo(() => {
    if (!page) return;
    const doc = new Y.Doc();
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/collab`;
    const provider = new WebsocketProvider(url, encodeURIComponent(page), doc, { disableBc: true, maxBackoffTime: 5000 });
    let last = 0;
    return {
      page,
      doc,
      provider,
      me: person,
      typing() {
        const now = Date.now();
        if (now - last < 1000) return;
        last = now;
        provider.awareness.setLocalStateField("typing", now);
      },
    } satisfies Live;
  }, [page, generation]);

  useEffect(() => {
    if (!live) return;
    const closed = (event: CloseEvent | null) => {
      if (event?.code !== RELOAD) return;
      live.provider.disconnect(); // this copy is replaced: no reconnecting it
      setGeneration((n) => n + 1);
    };
    live.provider.on("connection-close", closed);
    return () => {
      live.provider.off("connection-close", closed);
      live.provider.destroy();
      live.doc.destroy();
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
  const label = el.appendChild(document.createElement("span"));
  label.className = "live-caret-label";
  label.textContent = String(user.name ?? "Someone");
  return el;
}

export function selection(user: Record<string, unknown>) {
  return { nodeName: "span", class: "live-selection", style: `--person: ${String(user.color ?? fallback.color)}` };
}
