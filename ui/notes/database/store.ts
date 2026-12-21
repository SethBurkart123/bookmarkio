import { useEffect, useSyncExternalStore } from "react";
import type { Database, Page } from "../../../src/contracts.ts";
import { api } from "../../api.ts";
import { usePages } from "../pages.ts";

// One copy of each open database, shared by every place showing it (its own page, an embed, a linked view), so an edit in
// one shows in all at once. An edit applies here first and is saved after a short pause; saves go one at a time, the latest wins.
type Entry = { page?: Page; failed?: boolean; listeners: Set<() => void>; timer?: ReturnType<typeof setTimeout>; saving?: Promise<unknown>; dirty?: boolean; loading?: Promise<void> };
const entries = new Map<string, Entry>();
const entry = (id: string) => entries.get(id) ?? entries.set(id, { listeners: new Set() }).get(id)!;
const tell = (e: Entry) => e.listeners.forEach((l) => l());

function load(id: string) {
  const e = entry(id);
  return (e.loading ??= api("GET /api/pages/:id", { id }).then(
    (p) => {
      e.loading = undefined;
      if (e.dirty) return; // an edit made meanwhile wins over the copy that was on its way
      e.page = p;
      e.failed = false;
      tell(e);
    },
    () => {
      e.loading = undefined;
      e.failed = true;
      tell(e);
    },
  ));
}

function save(id: string) {
  const e = entry(id);
  clearTimeout(e.timer);
  const run = async () => {
    if (!e.dirty || !e.page?.database) return;
    e.dirty = false;
    const sent = e.page.database;
    try {
      const saved = await api("PATCH /api/pages/:id", { id, body: { database: sent } });
      if (!e.dirty) e.page = { ...saved, database: e.page.database };
      known.set(id, saved.updatedAt);
    } catch {
      e.dirty = true; // tried again with the next edit, or when the page is left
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
    () => entry(id).page,
  );
  const failed = entry(id).failed;
  useEffect(() => {
    const e = entry(id);
    if (!e.page && !e.loading) void load(id);
  }, [id]);
  useEffect(() => {
    const e = entry(id);
    if (!summary || !e.page || e.dirty || e.timer) return;
    if (summary.updatedAt > e.page.updatedAt && summary.updatedAt !== known.get(id)) void load(id);
  }, [summary?.updatedAt]);
  if (pages && !summary && (page || failed)) return null; // deleted
  if (failed) return null;
  return page;
}

/** Changes the database: shown everywhere at once, saved after a pause. */
export function updateDatabase(id: string, change: (db: Database) => Database) {
  const e = entry(id);
  if (!e.page?.database) return;
  e.page = { ...e.page, database: change(e.page.database) };
  e.dirty = true;
  tell(e);
  clearTimeout(e.timer);
  e.timer = setTimeout(() => {
    e.timer = undefined;
    void save(id);
  }, 400);
}

/** Saves now (leaving the page, closing the window). */
export const flushDatabase = (id: string) => (entry(id).dirty ? save(id) : Promise.resolve());

/** A database page this window has, without subscribing (a source reading another database). */
export const loadDatabasePage = async (id: string) => {
  const e = entry(id);
  if (!e.page) await load(id);
  return e.page;
};

addEventListener("pagehide", () => entries.forEach((e, id) => e.dirty && void save(id)));
