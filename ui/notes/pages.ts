import { useSyncExternalStore } from "react";
import type { AppEvent, PageSummary } from "../../src/contracts.ts";
import { api } from "../api.ts";

let pages: PageSummary[] | undefined;
let events: EventSource | undefined;
const listeners = new Set<() => void>();

function set(next: PageSummary[]) {
  pages = next;
  for (const listener of listeners) listener();
}

function apply(list: PageSummary[], e: AppEvent) {
  if (e.type === "page") return [...list.filter((p) => p.id !== e.page.id), e.page];
  if (e.type === "page.deleted") return list.filter((p) => !e.ids.includes(p.id));
  return list;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!events) {
    events = new EventSource("/api/events");
    // On every (re)connect, so nothing missed while disconnected stays stale. Events that arrive while the
    // snapshot is in flight are replayed onto it, and a snapshot from an earlier connection is dropped.
    let pending: AppEvent[] | undefined;
    events.onopen = async () => {
      const mine = (pending = []);
      const snapshot = await api("GET /api/pages");
      if (pending !== mine) return;
      pending = undefined;
      set(mine.reduce(apply, snapshot));
    };
    events.onmessage = (m) => {
      const e: AppEvent = JSON.parse(m.data);
      if (e.type === "bookmark" || e.type === "account.deleted") dispatchEvent(new CustomEvent("bookmarkest:bookmark", { detail: e }));
      if (pending) pending.push(e);
      else if (pages) set(apply(pages, e));
    };
  }
  return () => void listeners.delete(listener);
}

/** Every page, unordered (sort siblings by position, createdAt, id), kept current by the server's events; undefined until loaded. */
export const usePages = () => useSyncExternalStore(subscribe, () => pages);

export const pageTitle = (p: { title: string }) => p.title || "Untitled";

/** Shows a page in the main area; no id goes back to the library. */
export const openPage = (id?: string) => void dispatchEvent(new CustomEvent("bookmarkest:open-page", { detail: id }));

/** Creates a page or folder and opens it; a new folder's tree row starts in rename mode, since a folder has no title field of its own. */
export async function createPage(parentId?: string, kind?: "folder") {
  const page = await api("POST /api/pages", { body: { parentId, kind } });
  openPage(page.id);
  if (kind) dispatchEvent(new CustomEvent("bookmarkest:rename-page", { detail: page.id }));
}
