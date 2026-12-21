import { useEffect, useMemo, useState } from "react";
import { rowKey, type Database, type DbSource, type PageSummary, type RenderedBookmark } from "../../../src/contracts.ts";
import { filterRows, rowValues, type DbRow } from "../../../src/database.ts";
import { api } from "../../api.ts";
import { combine } from "../../filters.tsx";
import { bookmark } from "../references.tsx";
import { usePages } from "../pages.ts";
import { loadDatabasePage } from "./store.ts";

const LIMIT = 500; // a library source's rows when it sets none
const PAGE = 200; // the most the server sends in one answer
const DEPTH = 4; // databases fed by databases, at most this deep (a loop stops here too)

/** What one source brings: the library's matches (cached by query, dropped when a bookmark changes), or another database's rows. */
const cache = new Map<string, Promise<RenderedBookmark[]>>();
addEventListener("bookmarkest:bookmark", () => cache.clear());

function library(s: Extract<DbSource, { kind: "library" }>) {
  const params = { ...combine(s.filters), q: s.q, sort: "saved" as const };
  const limit = s.limit ?? LIMIT;
  const key = JSON.stringify([params, limit]);
  let found = cache.get(key);
  if (!found) {
    // The server sends at most PAGE at a time.
    const read = async (offset: number): Promise<RenderedBookmark[]> => {
      const size = Math.min(PAGE, limit - offset);
      const got = await api("GET /api/bookmarks", { query: { ...params, offset, limit: size } });
      return got.length < size || offset + size >= limit ? got : [...got, ...(await read(offset + size))];
    };
    found = read(0).catch((e) => {
      cache.delete(key);
      throw e;
    });
    cache.set(key, found);
  }
  return found;
}

// One load builds each database it reads once, however many sources name it, and never one already on the way down (a loop).
// waits records which databases each one is waiting on, so two that read each other from sibling sources don't wait forever.
type Walk = { path: string[]; memo: Map<string, Promise<{ rows: DbRow[]; failed: boolean }>>; waits: Map<string, Set<string>> };

/** Whether waiting on `from` would (through what it waits on) end up waiting on `to`. */
function reaches(waits: Walk["waits"], from: string, to: string, seen = new Set<string>()): boolean {
  if (from === to) return true;
  if (seen.has(from)) return false;
  seen.add(from);
  return [...(waits.get(from) ?? [])].some((next) => reaches(waits, next, to, seen));
}

/** The bookmarks a database's sources bring, each once, in source order, without the ones taken out. */
async function sourced(db: Database, id: string, pages: PageSummary[], walk: Walk): Promise<{ bookmarks: RenderedBookmark[]; failed: boolean }> {
  let failed = false;
  const lists = await Promise.all(
    db.sources.map(async (s): Promise<RenderedBookmark[]> => {
      try {
        if (s.kind === "library") return await library(s);
        if (walk.path.length >= DEPTH || s.database === id || walk.path.includes(s.database)) return [];
        const summary = pages.find((p) => p.id === s.database);
        if (!summary) return []; // deleted: nothing to bring, and nothing failed
        const other = await loadDatabasePage(s.database, summary.updatedAt);
        if (!other?.database) throw new Error("Couldn't read a source database");
        if (reaches(walk.waits, other.id, id)) return []; // it already waits on this one: a loop
        const waiting = walk.waits.get(id) ?? new Set<string>();
        walk.waits.set(id, waiting.add(other.id));
        // Kept by the way down as well, since how deep it is and what is above it decide what it can read.
        const key = [other.id, ...walk.path, id].join(" ");
        if (!walk.memo.has(key)) walk.memo.set(key, rowsOf(other.database, other.id, pages, { ...walk, path: [...walk.path, id] }));
        const rows = await walk.memo.get(key)!.finally(() => waiting.delete(other.id));
        if (rows.failed) failed = true;
        const view = other.database.views.find((v) => v.id === s.view) ?? other.database.views[0];
        return filterRows(rows.rows, view ?? {}).flatMap((r) => (r.kind === "bookmark" ? [r.bookmark as RenderedBookmark] : []));
      } catch {
        failed = true;
        return [];
      }
    }),
  );
  const removed = new Set(db.removed ?? []);
  const seen = new Set<string>();
  const bookmarks = lists.flat().filter((b) => !removed.has(b.id) && !seen.has(b.id) && seen.add(b.id));
  return { bookmarks, failed };
}

/** Every row of a database: its sources' bookmarks, then the ones added by hand, then its own pages. */
export async function rowsOf(db: Database, id: string, pages: PageSummary[], walk: Walk = { path: [], memo: new Map(), waits: new Map() }): Promise<{ rows: DbRow[]; failed: boolean }> {
  const [{ bookmarks, failed: unread }, read] = await Promise.all([sourced(db, id, pages, walk), Promise.all(db.items.map((b) => bookmark(b, 8000)))]);
  // A hand-added bookmark that is gone is left out; one that couldn't be read says so. Its id can be as long as a database
  // takes (src/pages.ts), past the 512 a reference in text is read to.
  const failed = unread || read.includes("failed");
  const added = read.map((r) => (r && r !== "failed" ? r : undefined));
  const fromSources = new Set(bookmarks.map((b) => b.id));
  const values = (key: string) => rowValues(db, key);
  const rows: DbRow[] = [
    ...bookmarks.map((b): DbRow => ({ key: rowKey("bookmark", b.id), kind: "bookmark", bookmark: b, values: values(rowKey("bookmark", b.id)) })),
    ...added.flatMap((b): DbRow[] =>
      b && !fromSources.has(b.id) ? [{ key: rowKey("bookmark", b.id), kind: "bookmark", bookmark: b, values: values(rowKey("bookmark", b.id)), manual: true }] : [],
    ),
    ...pages
      .filter((p) => p.parentId === id && p.kind !== "folder")
      .toSorted((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt))
      .map((p): DbRow => ({ key: rowKey("page", p.id), kind: "page", page: p, values: values(rowKey("page", p.id)) })),
  ];
  return { rows, failed };
}

/** The database's rows, loaded again when its sources, hand-added bookmarks or pages change, or a bookmark changes anywhere. */
export function useRows(id: string, db: Database | undefined) {
  const pages = usePages();
  const [state, setState] = useState<{ rows: DbRow[]; failed: boolean; at: string }>();
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const changed = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setVersion((v) => v + 1), 300); // a sync files many bookmarks at once
    };
    addEventListener("bookmarkest:bookmark", changed);
    return () => {
      clearTimeout(timer);
      removeEventListener("bookmarkest:bookmark", changed);
    };
  }, []);
  // The parts of the database the rows come from; a value, a view or a property changing only re-reads below.
  const shape = db && JSON.stringify([db.sources, db.items, db.removed]);
  // Its own pages, and when it reads other databases, any page (their rows and settings can change too).
  const reads = db?.sources.some((s) => s.kind === "database");
  const kids = pages?.filter((p) => reads || p.parentId === id).map((p) => `${p.id}:${p.updatedAt}:${p.position}`).join();
  useEffect(() => {
    if (!db || !pages) return;
    let live = true;
    const at = `${shape}|${version}`;
    void rowsOf(db, id, pages).then((r) => live && setState({ ...r, at }));
    return () => void (live = false);
  }, [shape, kids, version, !!pages]);
  // Values are read off the database as it is now, so an edit shows without loading anything.
  const rows = useMemo(() => state?.rows.map((r) => ({ ...r, values: db ? rowValues(db, r.key) : {} }) as DbRow), [state, db?.values, db?.properties]);
  return { rows, failed: state?.failed ?? false, loading: !state };
}
