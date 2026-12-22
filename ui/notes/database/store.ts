import { useEffect, useSyncExternalStore } from "react";
import type { Database, Page } from "../../../src/contracts.ts";
import { rebase } from "../../../src/database.ts";
import { api } from "../../api.ts";
import { usePages } from "../pages.ts";
import { runtime } from "../../runtime.ts";
import { toastManager } from "@/components/ui/toast";

// One copy of each open database, shared by every place showing it (its own page, an embed, a linked view), so an edit in
// one shows in all at once. An edit applies here first and is saved after a short pause, naming the copy it was made on.
// When the server has a newer one (another window, another device, an AI connection), the edits not yet saved are made
// again on that copy and sent once more: nothing saved elsewhere is overwritten unseen.
type Change = (db: Database) => Database;
type Entry = {
  page?: Page; // what this window shows: the server's copy with the unsaved changes on it
  base?: Page; // the server's copy the unsaved changes go on
  pending: Change[];
  failed?: boolean;
  listeners: Set<() => void>;
  timer?: ReturnType<typeof setTimeout>;
  saving?: Promise<unknown>;
  loads: number; // counts loads, so an answer that started before a newer one is dropped
};
const entries = new Map<string, Entry>();
const entry = (id: string) => entries.get(id) ?? entries.set(id, { listeners: new Set(), pending: [], loads: 0 }).get(id)!;
const tell = (e: Entry) => e.listeners.forEach((l) => l());
const apply = (base: Page, changes: Change[]): Page => (base.database ? { ...base, database: changes.reduce((db, c) => c(db), base.database) } : base);

// Edits not yet saved when the window closes are sent once more as it goes, and kept here until a later start sees the server has them.
// Each window keeps its own, by database and window, each in a storage item of its own: windows don't lock storage for each
// other, so one window rewriting a shared item could drop what another just wrote.
type Stored = { base: Database; database: Database; databaseRevision: number };
const WINDOW = crypto.randomUUID();
const draftKey = (id: string, window = WINDOW) => `${id} ${window}`;
const STORE = runtime.hosted ? `bookmarkio:database-drafts:${runtime.email ?? "signed-out"}` : "bookmarkest:database-drafts";
const itemOf = (key: string) => `${STORE}:${key}`;
/** Every kept draft, by its key (the database's id and the window's). */
const stored = (): Record<string, Stored> => {
  const all: Record<string, Stored> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const item = localStorage.key(i);
      if (!item?.startsWith(STORE + ":")) continue;
      try {
        all[item.slice(STORE.length + 1)] = JSON.parse(localStorage.getItem(item)!);
      } catch {} // one unreadable draft leaves the rest
    }
  } catch {} // storage blocked: there are none
  return all;
};
function keep(key: string, draft?: Stored) {
  try {
    if (draft) localStorage.setItem(itemOf(key), JSON.stringify(draft));
    else localStorage.removeItem(itemOf(key));
  } catch {
    // Full or blocked storage: the send on the way out is all there is.
  }
}

/** Reads the server's copy and lays the unsaved changes over it, and over those any kept from a window that closed before saving. */
async function load(id: string): Promise<boolean> {
  const e = entry(id);
  const n = ++e.loads;
  try {
    const p = await api("GET /api/pages/:id", { id });
    if (n !== e.loads) return false;
    // Drafts of windows that closed with this database unsaved: this window takes them on, and keeps them as its own if it
    // closes before saving.
    for (const [key, left] of Object.entries(stored())) {
      if (key === draftKey(id) || (key !== id && !key.startsWith(id + " "))) continue; // this window's own edits are in pending
      keep(key);
      // What that window changed from the copy it had is made again on this one: a part that did arrive changes nothing,
      // and what others saved meanwhile stays.
      if (left.base && p.database) {
        // When the database moved on since, that window's own save on the way out may be what moved it, and an edit made
        // after that must not be undone: a field changed since keeps its new value.
        const keep = (p.databaseRevision ?? 0) !== left.databaseRevision;
        const change = (db: Database) => rebase(left.base, left.database, db, { keep });
        if (JSON.stringify(change(p.database)) !== JSON.stringify(p.database)) {
          e.pending.unshift(change);
          clearTimeout(e.timer);
          e.timer = setTimeout(() => void save(id), 0);
        }
      }
    }
    e.base = p;
    e.page = apply(p, e.pending);
    e.failed = false;
  } catch {
    if (n !== e.loads) return false;
    e.failed = true;
    tell(e);
    return false;
  }
  tell(e);
  return true;
}

function save(id: string) {
  const e = entry(id);
  clearTimeout(e.timer);
  e.timer = undefined;
  const run = async (): Promise<void> => {
    if (!e.pending.length || !e.base?.database) return;
    const sent = e.pending.length;
    const database = apply(e.base, e.pending).database!;
    try {
      const saved = await api("PATCH /api/pages/:id", { id, body: { database, databaseRevision: e.base.databaseRevision ?? 0 } });
      e.loads++; // a load that started before this save answers with the copy this save replaced
      e.base = saved;
      e.pending = e.pending.slice(sent);
      e.page = apply(saved, e.pending);
      known.set(id, saved.updatedAt);
      if (!e.pending.length) keep(draftKey(id)); // only this window's own: another's stays until a window loads it
      tell(e);
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 409) {
        // Saved elsewhere since: the same edits again, on that copy. If that copy can't be read, they wait for the next change.
        if (await load(id)) return run();
        toastManager.add({ type: "error", title: "Couldn't save the database. It will try again with your next change." });
        return;
      }
      if (status === 400 || status === 404) {
        // The server will not take this database as it stands: these edits go, rather than every later one failing behind them.
        e.pending = e.pending.slice(sent);
        if (!e.pending.length) keep(draftKey(id));
        await load(id);
        toastManager.add({ type: "error", title: "Couldn't save that change to the database.", description: (err as Error).message });
        return;
      }
      toastManager.add({ type: "error", title: "Couldn't save the database. It will try again with your next change." });
    }
  };
  e.saving = (e.saving ?? Promise.resolve()).then(run);
  return e.saving;
}

// The updatedAt of the copy this window saved last, so its own save coming back as an event is not taken for someone else's edit.
const known = new Map<string, string>();

/** The database page, kept current with edits made elsewhere (another window, an AI connection); undefined while loading, null when gone. */
export function useDatabasePage(id: string): Page | null | undefined {
  const pages = usePages();
  const summary = pages?.find((p) => p.id === id);
  const page = useSyncExternalStore(
    (l) => {
      const e = entry(id);
      e.listeners.add(l);
      return () => void e.listeners.delete(l);
    },
    // A failed read changes what the hook returns, so the view stops showing it as loading.
    () => entry(id).page ?? (entry(id).failed ? null : undefined),
  );
  const failed = entry(id).failed;
  useEffect(() => {
    if (!entry(id).page) void load(id);
  }, [id]);
  useEffect(() => {
    const e = entry(id);
    if (summary && e.base && summary.updatedAt > e.base.updatedAt && summary.updatedAt !== known.get(id)) void load(id);
  }, [summary?.updatedAt, page?.updatedAt]); // the page too: an edit made elsewhere while this one loaded
  if (pages && !summary && (page || failed)) return null; // deleted
  if (failed) return null;
  return page;
}

/** Changes the database: shown everywhere at once, saved after a pause. */
export function updateDatabase(id: string, change: Change) {
  const e = entry(id);
  if (!e.page?.database) return;
  e.pending.push(change);
  e.page = { ...e.page, database: change(e.page.database) };
  tell(e);
  clearTimeout(e.timer);
  e.timer = setTimeout(() => void save(id), 400);
}

/** A database page as this window has it, loaded first when it has none or the list of pages says there is a newer one (a source reading another database). */
export const loadDatabasePage = async (id: string, updatedAt?: string) => {
  const e = entry(id);
  if (!e.page || (updatedAt && e.base && updatedAt > e.base.updatedAt)) await load(id);
  return e.page;
};

/** Writes down what a database has not saved, for a later start to send, and returns it. */
function keepUnsaved(e: Entry, id: string): Stored | undefined {
  if (!e.pending.length || !e.base?.database) return;
  const draft: Stored = { base: e.base.database, database: apply(e.base, e.pending).database!, databaseRevision: e.base.databaseRevision ?? 0 };
  keep(draftKey(id), draft);
  return draft;
}

/** Saves every database now, for an app about to destroy the view without a pagehide. */
export async function flushDatabases(): Promise<void> {
  entries.forEach(keepUnsaved); // first, in case the app gives up waiting for an unreachable server
  await Promise.all([...entries.keys()].map(save));
  entries.forEach(keepUnsaved);
}

addEventListener("pagehide", () =>
  entries.forEach((e, id) => {
    const draft = keepUnsaved(e, id);
    if (!draft) return;
    const body = JSON.stringify({ database: draft.database, databaseRevision: draft.databaseRevision });
    // Browsers refuse a keepalive body over 64 KB; then what is kept above is sent on the next start.
    void fetch(`/api/pages/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body, keepalive: body.length < 60_000 }).catch(() => {});
  }),
);
