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

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!events) {
    events = new EventSource("/api/events");
    // On every (re)connect, so nothing missed while disconnected stays stale.
    events.onopen = () => void api("GET /api/pages").then(set);
    events.onmessage = (m) => {
      const e: AppEvent = JSON.parse(m.data);
      if (e.type === "page") set([...(pages ?? []).filter((p) => p.id !== e.page.id), e.page]);
      else if (e.type === "page.deleted") set((pages ?? []).filter((p) => !e.ids.includes(p.id)));
    };
  }
  return () => void listeners.delete(listener);
}

/** Every page, unordered (sort siblings by position), kept current by the server's events; undefined until loaded. */
export const usePages = () => useSyncExternalStore(subscribe, () => pages);

export const pageTitle = (p: { title: string }) => p.title || "Untitled";

/** Shows a page in the main area; no id goes back to the library. */
export const openPage = (id?: string) => void dispatchEvent(new CustomEvent("bookmarkest:open-page", { detail: id }));
