/**
 * What a database's views do to its rows: the built-in properties, a row's value for any property, and filtering, sorting,
 * grouping, colouring and charting. Pure, so the app's views and the AI connection's query_database answer the same way.
 */
import type { Bookmark, Database, DbColorRule, DbFilterValue, DbProperty, DbPropertyType, DbView, LibraryFilter, PageSummary, TagColor } from "./contracts";

/** A row: a bookmark (from a source or added by hand) or one of the database's own pages, with its values for the database's own properties. */
export type DbRow =
  | { key: string; kind: "bookmark"; bookmark: Bookmark; values: Record<string, unknown>; manual?: boolean }
  | { key: string; kind: "page"; page: Pick<PageSummary, "id" | "title" | "icon" | "createdAt" | "updatedAt" | "excerpt">; values: Record<string, unknown> };

/** A property as views see it: the database's own, or one every row has. */
export type DbColumn = DbProperty & { builtin?: true; bookmarkOnly?: true };

const TYPE_OPTIONS = [{ value: "bookmark" }, { value: "page" }];
const STATUS_OPTIONS = [{ value: "inbox" }, { value: "archive" }];
const MEDIA_OPTIONS = [{ value: "image" }, { value: "video" }, { value: "audio" }, { value: "other" }];
export const BUILTIN: DbColumn[] = [
  { id: "title", name: "Name", type: "text", builtin: true },
  { id: "type", name: "Type", type: "select", options: TYPE_OPTIONS, builtin: true },
  { id: "platform", name: "Platform", type: "select", builtin: true, bookmarkOnly: true },
  { id: "author", name: "Author", type: "text", builtin: true, bookmarkOnly: true },
  { id: "tags", name: "Tags", type: "multi", builtin: true, bookmarkOnly: true },
  { id: "collections", name: "Collections", type: "multi", builtin: true, bookmarkOnly: true },
  { id: "url", name: "Link", type: "url", builtin: true, bookmarkOnly: true },
  { id: "posted", name: "Posted", type: "date", builtin: true, bookmarkOnly: true },
  { id: "saved", name: "Added", type: "date", builtin: true },
  { id: "edited", name: "Edited", type: "date", builtin: true },
  { id: "note", name: "Note", type: "text", builtin: true, bookmarkOnly: true },
  { id: "media", name: "Media", type: "multi", options: MEDIA_OPTIONS, builtin: true, bookmarkOnly: true },
  { id: "status", name: "Archive", type: "select", options: STATUS_OPTIONS, builtin: true, bookmarkOnly: true },
];
/** Shown in a new view until the user picks: the name, where it's from, its tags and when it was added, then every own property. */
export const DEFAULT_SHOWN = ["title", "tags", "saved"]; // the name cell already carries the platform's icon

export const columns = (db: Pick<Database, "properties">): DbColumn[] => [...BUILTIN, ...db.properties];

const firstLine = (text: string) => text.trimStart().split("\n")[0]!.slice(0, 200);

/** A row's value for a property: a string, a string[] (multi), a number, a boolean, an ISO date, or undefined when it has none. */
export function valueOf(row: DbRow, id: string): unknown {
  if (row.kind === "page") {
    const p = row.page;
    switch (id) {
      case "title": return p.title || "Untitled";
      case "type": return "page";
      case "saved": return p.createdAt;
      case "edited": return p.updatedAt;
    }
  } else {
    const b = row.bookmark;
    switch (id) {
      case "title": return b.title || firstLine(b.text) || b.url;
      case "type": return "bookmark";
      case "platform": return b.plugin;
      case "author": return b.author ?? b.creator?.name;
      case "tags": return b.tags;
      case "collections": return b.collections;
      case "url": return b.url;
      case "posted": return b.createdAt ?? b.savedAt;
      case "saved": return b.savedAt;
      case "note": return b.note;
      case "media": return [...new Set(b.attachments.map((a) => a.type))];
      case "status": return b.archived ? "archive" : "inbox";
    }
  }
  if (BUILTIN.some((c) => c.id === id)) return undefined;
  return row.values[id];
}

const empty = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
const text = (v: unknown) => (Array.isArray(v) ? v.join(", ") : v === undefined || v === null ? "" : String(v));
const day = (v: unknown) => (typeof v === "string" ? v.slice(0, 10) : undefined);
/** The values a select-like filter compares: each of a multi's, a checkbox as "true" or "false". */
const optionValues = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === "boolean" ? [String(v)] : empty(v) ? [] : [String(v)]);

export function matches(value: unknown, f: DbFilterValue): boolean {
  if (f.kind === "options") {
    if (!f.values.length) return true;
    const has = optionValues(value).some((v) => f.values.includes(v));
    return f.op === "is not" ? !has : has;
  }
  if (f.kind === "number") {
    if (typeof value !== "number") return f.min === undefined && f.max === undefined;
    return (f.min === undefined || value >= f.min) && (f.max === undefined || value <= f.max);
  }
  if (f.kind === "date") {
    if (!f.from && !f.to) return true;
    const d = day(value);
    if (!d) return false;
    const from = f.op === "to" ? undefined : f.from;
    const to = f.op === "from" ? undefined : f.to;
    return (!from || d >= from) && (!to || d <= to);
  }
  const op = f.op ?? "contains";
  if (op === "is empty") return empty(value);
  if (op === "is not empty") return !empty(value);
  const q = f.query.trim().toLowerCase();
  if (!q) return true;
  const t = text(value).toLowerCase();
  switch (op) {
    case "is": return Array.isArray(value) ? value.some((v) => String(v).toLowerCase() === q) : t === q;
    case "is not": return Array.isArray(value) ? !value.some((v) => String(v).toLowerCase() === q) : t !== q;
    case "does not contain": return !t.includes(q);
    case "starts with": return t.startsWith(q);
    case "ends with": return t.endsWith(q);
    default: return t.includes(q);
  }
}

/** The rows every filter of the view matches, and the search (any shown text) when there is one. */
export function filterRows(rows: DbRow[], view: Pick<DbView, "filters">, search?: string, searchIn: string[] = ["title"]): DbRow[] {
  const q = search?.trim().toLowerCase();
  return rows.filter(
    (r) => (view.filters ?? []).every((f) => matches(valueOf(r, f.id), f.value)) && (!q || searchIn.some((id) => text(valueOf(r, id)).toLowerCase().includes(q))),
  );
}

const compare = (a: unknown, b: unknown): number => {
  if (empty(a) || empty(b)) return Number(empty(a)) - Number(empty(b)); // the empty ones last, either way
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(b) - Number(a);
  return text(a).localeCompare(text(b), undefined, { numeric: true, sensitivity: "base" });
};

/** The view's sort, its first key deciding; without one, rows stay in source order. Empty values sort last in both directions. */
export function sortRows(rows: DbRow[], sort: DbView["sort"] = []): DbRow[] {
  if (!sort.length) return rows;
  return rows.toSorted((x, y) => {
    for (const s of sort) {
      const a = valueOf(x, s.id);
      const b = valueOf(y, s.id);
      if (empty(a) !== empty(b)) return Number(empty(a)) - Number(empty(b));
      const c = compare(a, b);
      if (c) return s.desc ? -c : c;
    }
    return 0;
  });
}

/** The group a value falls in: a select's value, each of a multi's, a checkbox's state, a date's month, else the text itself; "" for none. */
export function groupKeys(value: unknown, type: DbPropertyType | undefined): string[] {
  if (type === "checkbox") return [String(value === true)];
  if (empty(value)) return [""];
  if (type === "date") return [String(value).slice(0, 7)];
  if (Array.isArray(value)) return [...new Set(value.map(String))];
  return [String(value)];
}

export type DbGroup = { key: string; rows: DbRow[] };

/**
 * Rows by the group property's value: a row with several (a multi) is in each of its groups. Groups follow the property's
 * options, then the other values in order (dates newest first), then "no value" last; a hidden group is left out.
 */
export function groupRows(rows: DbRow[], column: DbColumn | undefined, hidden: string[] = []): DbGroup[] {
  if (!column) return [{ key: "", rows }];
  const groups = new Map<string, DbRow[]>();
  for (const o of column.options ?? []) groups.set(o.value, []);
  if (column.type === "checkbox") for (const v of ["true", "false"]) groups.set(v, []);
  for (const r of rows) for (const k of groupKeys(valueOf(r, column.id), column.type)) (groups.get(k) ?? groups.set(k, []).get(k)!).push(r);
  const known = new Set([...(column.options ?? []).map((o) => o.value), "true", "false"]);
  const keys = [...groups.keys()];
  const rest = keys.filter((k) => k && !known.has(k)).sort((a, b) => (column.type === "date" ? b.localeCompare(a) : a.localeCompare(b, undefined, { numeric: true })));
  const order = [...keys.filter((k) => known.has(k)), ...rest, ...(groups.has("") ? [""] : [])];
  return order.filter((k) => !hidden.includes(k)).map((key) => ({ key, rows: groups.get(key)! }));
}

/** The colour of the first rule the row matches. */
export const colorOf = (row: DbRow, rules: DbColorRule[] = []): TagColor | undefined => rules.find((r) => matches(valueOf(row, r.property), r.value))?.color;

/** One bar, point or slice per group of x: how many rows it holds, or the sum, average, least or most of a number property over them. */
export function chartData(rows: DbRow[], x: DbColumn, y?: NonNullable<DbView["chart"]>["y"], hidden: string[] = []) {
  return groupRows(rows, x, hidden).map(({ key, rows }) => {
    if (!y) return { key, value: rows.length };
    const nums = rows.map((r) => valueOf(r, y.property)).filter((v): v is number => typeof v === "number");
    const value = !nums.length ? 0 : y.agg === "sum" ? nums.reduce((a, b) => a + b, 0) : y.agg === "avg" ? nums.reduce((a, b) => a + b, 0) / nums.length : y.agg === "min" ? Math.min(...nums) : Math.max(...nums);
    return { key, value };
  });
}

/** The view's rows: filtered, then sorted. */
export const viewRows = (rows: DbRow[], view: DbView, search?: string) => sortRows(filterRows(rows, view, search), view.sort);

/** The property a board groups by when none is picked: the first select-like one, else Type. */
export function boardGroup(db: Pick<Database, "properties">, view: DbView): string {
  return view.group ?? db.properties.find((p) => p.type === "select" || p.type === "multi" || p.type === "checkbox")?.id ?? "type";
}

/** A row's values for the database's own properties: an untouched checkbox reads unchecked, as its group and its filter say. */
export function rowValues(db: Pick<Database, "properties" | "values">, key: string): Record<string, unknown> {
  const own = db.values[key] ?? {};
  const unset = db.properties.filter((p) => p.type === "checkbox" && typeof own[p.id] !== "boolean");
  return unset.length ? { ...own, ...Object.fromEntries(unset.map((p) => [p.id, false])) } : own;
}

/** A fresh database: no sources, no properties of its own, one table view. */
export function newDatabase(): Database {
  return { sources: [], items: [], properties: [], values: {}, views: [{ id: crypto.randomUUID(), name: "Table", layout: "table" }] };
}

/** A library source's filters as the bookmark query the server takes: any scope, every tag, none of the left-out ones. */
export function libraryQuery(filters: LibraryFilter[]) {
  const [not, is] = [filters.filter((f) => f.not), filters.filter((f) => !f.not)];
  // As the library combines them: a creator's platform scopes its author too.
  const scopes = (list: LibraryFilter[]) => [...new Set(list.flatMap((f) => (f.plugin ? [f.collection ? `${f.plugin}/${f.collection}` : f.plugin] : [])))];
  const one = <K extends "author" | "authorHas" | "posted" | "saved" | "status">(key: K) => filters.find((f) => f[key])?.[key];
  const some = <T,>(list: T[]) => (list.length ? list : undefined);
  return {
    scope: some(scopes(is)),
    notScope: some(scopes(not)),
    tag: some([...new Set(is.flatMap((f) => f.tag ?? []))]),
    notTag: some([...new Set(not.flatMap((f) => f.tag ?? []))]),
    author: one("author"),
    authorHas: one("authorHas"),
    posted: one("posted"),
    saved: one("saved"),
    media: some([...new Set(filters.flatMap((f) => f.media ?? []))]),
    status: one("status"),
  };
}

/** A value of one property type read as another: text keeps its words, a single choice becomes a list of one and back, numbers and
 * days keep what reads as one; what can't be carried over is dropped, so no row holds a value its property can't show. */
export function convertValue(value: unknown, to: DbPropertyType): unknown {
  if (value === null || value === undefined) return undefined;
  const list = Array.isArray(value) ? value.map(String).filter(Boolean) : typeof value === "boolean" ? [] : [String(value)].filter(Boolean);
  // A choice is an option's name, which holds at most 200 characters: longer text is cut there rather than refused on save.
  const choices = list.map((v) => v.slice(0, 200));
  switch (to) {
    case "multi": return choices.length ? [...new Set(choices)] : undefined;
    case "select": return choices[0];
    case "text":
    case "url": return list.length ? list.join(", ") : undefined;
    case "number": {
      const n = typeof value === "number" ? value : Number(list[0]);
      return list.length && Number.isFinite(n) ? n : undefined;
    }
    case "checkbox": return typeof value === "boolean" ? value : list[0] === "true" ? true : undefined;
    case "date": {
      // Stored as a calendar day (YYYY-MM-DD), the form the date editor and date filters read.
      const t = list[0];
      if (!t) return undefined;
      if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
      const d = new Date(t);
      if (Number.isNaN(d.getTime())) return undefined;
      const pad = (n: number) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }
  }
}

/** The database with a property's type changed: every row's value converted, and a choice property's options covering them. */
export function retype(db: Database, id: string, type: DbPropertyType): Database {
  const values: Database["values"] = {};
  const seen = new Set<string>();
  for (const [key, row] of Object.entries(db.values)) {
    if (!(id in row)) {
      values[key] = row;
      continue;
    }
    const { [id]: old, ...rest } = row;
    const next = convertValue(old, type);
    if (next !== undefined) {
      rest[id] = next as never;
      for (const v of [next].flat()) if (typeof v === "string") seen.add(v);
    }
    values[key] = rest;
  }
  const properties = db.properties.map((p) => {
    if (p.id !== id) return p;
    if (type !== "select" && type !== "multi") return { ...p, type, options: undefined };
    const options = p.options ?? [];
    const added = [...seen].filter((v) => v.length <= 200 && !options.some((o) => o.value === v)).map((value) => ({ value }));
    return { ...p, type, options: [...options, ...added].slice(0, 500) };
  });
  return { ...db, properties, values };
}

/** What changed from base to draft, made again on current: each value, each source, property and view (by id) and each
 * hand-added or taken-out bookmark that the draft changed, and nothing else, so changes saved meanwhile stay. With keep,
 * a field that current also changed from base keeps current's: for a draft that may already have been saved before current. */
export function rebase(base: Database, draft: Database, current: Database, { keep = false } = {}): Database {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const byId = <T extends { id: string }>(was: T[], now: T[], into: T[]): T[] => {
    let out = into.filter((x) => !was.some((w) => w.id === x.id) || now.some((n) => n.id === x.id));
    for (const n of now) {
      const w = was.find((x) => x.id === n.id);
      if (w && same(w, n)) continue;
      if (keep && w && !into.some((x) => x.id === n.id)) continue; // taken out since
      // An entry that both sides have takes only the fields this draft changed, so a field changed elsewhere stays.
      const merge = (x: T): T => {
        if (!w) return n;
        const next = { ...x } as Record<string, unknown>;
        for (const k of new Set([...Object.keys(w), ...Object.keys(n)])) {
          const a = (w as Record<string, unknown>)[k];
          const b = (n as Record<string, unknown>)[k];
          if (same(a, b)) continue;
          if (keep && !same((x as Record<string, unknown>)[k], a)) continue;
          if (b === undefined) delete next[k];
          else next[k] = b;
        }
        return next as T;
      };
      out = out.some((x) => x.id === n.id) ? out.map((x) => (x.id === n.id ? merge(x) : x)) : [...out, n];
    }
    return out;
  };
  const strings = (was: string[] = [], now: string[] = [], into: string[] = []) => [
    ...into.filter((x) => !(was.includes(x) && !now.includes(x))),
    ...now.filter((x) => !was.includes(x) && !into.includes(x)),
  ];
  const values: Database["values"] = { ...current.values };
  for (const key of new Set([...Object.keys(base.values), ...Object.keys(draft.values)])) {
    const was = base.values[key] ?? {};
    const now = draft.values[key] ?? {};
    for (const p of new Set([...Object.keys(was), ...Object.keys(now)])) {
      if (same(was[p], now[p])) continue;
      if (keep && !same(current.values[key]?.[p], was[p])) continue;
      const row = { ...values[key] };
      if (p in now) row[p] = now[p]!;
      else delete row[p];
      values[key] = row;
    }
  }
  const removed = strings(base.removed, draft.removed, current.removed);
  return {
    ...current,
    sources: byId(base.sources, draft.sources, current.sources),
    items: strings(base.items, draft.items, current.items),
    ...(removed.length || current.removed ? { removed } : {}),
    properties: byId(base.properties, draft.properties, current.properties),
    values,
    views: byId(base.views, draft.views, current.views),
  };
}
