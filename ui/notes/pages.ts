import { useSyncExternalStore } from "react";
import type { AppEvent, Page, PageSummary } from "../../src/contracts.ts";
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
    let opened = false;
    events.onopen = async () => {
      // Bookmark events missed while disconnected aren't replayed, so whatever holds bookmarks reads them again.
      if (opened) dispatchEvent(new CustomEvent("bookmarkest:bookmark", { detail: { type: "resync" } }));
      opened = true;
      const mine = (pending = []);
      const snapshot = await api("GET /api/pages");
      if (pending !== mine) return;
      pending = undefined;
      set(mine.reduce(apply, snapshot));
    };
    events.onerror = () => {
      if (pages || pending) return;
      // Refused for good (no account, on a page opened by its link): there are no pages to wait for.
      if (events!.readyState === EventSource.CLOSED) set([]);
      // Offline, the phone app still answers with the list it kept.
      else api("GET /api/pages").then((kept) => pages || set(kept), () => {});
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
/** The pages as last loaded, outside React (the sidebar keeps them loaded); undefined before the first load. */
export const currentPages = () => pages;

export const pageTitle = (p: { title: string }) => p.title || "Untitled";

/** Moves pages in the list at once, then on the server (no parent is the top level, no position the end); a refused move reloads the list. */
export function movePages(moves: { id: string; parentId?: string; position?: number }[]) {
  if (pages) set(pages.map((p) => { const m = moves.find((x) => x.id === p.id); return m ? { ...p, parentId: m.parentId, position: m.position ?? p.position } : p; }));
  Promise.all(moves.map((m) => api("PATCH /api/pages/:id", { id: m.id, body: { parentId: m.parentId ?? null, position: m.position } }))).catch(() => api("GET /api/pages").then(set));
}

/** Shows a page in the main area; no id goes back to the library. */
export const openPage = (id?: string) => void dispatchEvent(new CustomEvent("bookmarkest:open-page", { detail: id }));

/** The address of a page the server is still creating. */
export const NEW = "new";
/** The page last opened as NEW: the server's answer, and its id once that is in. */
export let created: { page: Promise<Page>; id?: string } | undefined;
let creating = false;

/** Creates a page, database or folder and opens it (a database on its own page, its title field focused); a new folder's tree row starts in rename mode, since a folder has no title field of its own.
 * A page opens blank at once, so what is typed before the server answers lands in it. */
export async function createPage(parentId?: string, kind?: "folder" | "database") {
  if (creating) return; // a second press while one is on its way would make a second page
  creating = true;
  const page = api("POST /api/pages", { body: { parentId, kind } }).finally(() => (creating = false));
  if (!kind) {
    const made: NonNullable<typeof created> = (created = { page });
    void page.then((p) => (made.id = p.id));
    return openPage(NEW);
  }
  const { id } = await page;
  openPage(id);
  if (kind === "folder") dispatchEvent(new CustomEvent("bookmarkest:rename-page", { detail: id }));
}
