import { afterAll, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { keyed } from "./mcp";
import type { Bookmark, Database, DbView, Page } from "../src/contracts";
import { boardGroup, chartData, colorOf, columns, convertValue, filterRows, groupRows, libraryQuery, matches, newDatabase, rebase, retype, rowValues, sortRows, valueOf, viewRows, type DbRow } from "../src/database";
import { databaseRows, pages } from "../src/pages";
import { isDatabase } from "../sync-server/page-model";
import { serve, type Deps } from "../src/server";
import { db as sqlite, store } from "../src/store";
import { HOSTILE_BOOKMARKS, HOSTILE_TITLES, hostileDatabase } from "./fixtures/hostile-database";

const mark = (n: number, over: Partial<Bookmark> = {}): Bookmark => ({
  id: `db-test:${n}`,
  accountId: "db-test",
  plugin: "web",
  externalId: String(n),
  url: `https://example.com/${n}`,
  text: `Post ${n}`,
  title: `Post ${n}`,
  savedAt: `2026-0${n}-01T00:00:00Z`,
  attachments: [],
  collections: ["Added"],
  tags: [],
  meta: {},
  ...over,
});
const row = (b: Bookmark, values: Record<string, unknown> = {}): DbRow => ({ key: `bookmark:${b.id}`, kind: "bookmark", bookmark: b, values });
const pageRow = (id: string, title: string, values: Record<string, unknown> = {}): DbRow => ({
  key: `page:${id}`,
  kind: "page",
  page: { id, title, createdAt: "2026-05-01T00:00:00Z", updatedAt: "2026-05-02T00:00:00Z", excerpt: "" },
  values,
});

const STATUS = "status-prop";
const SCORE = "score-prop";
const db: Database = {
  ...newDatabase(),
  properties: [
    { id: STATUS, name: "Status", type: "select", options: [{ value: "Doing" }, { value: "Done" }] },
    { id: SCORE, name: "Score", type: "number" },
  ],
};
const rows = [
  row(mark(1, { tags: ["a", "b"] }), { [STATUS]: "Done", [SCORE]: 3 }),
  row(mark(2, { tags: ["b"], title: "" , text: "Second post\nmore" }), { [STATUS]: "Doing", [SCORE]: 5 }),
  row(mark(3), { [SCORE]: 1 }),
  pageRow("p1", "A page", { [STATUS]: "Done" }),
];

test("a row's value: built-ins from the bookmark or page, the rest from the database", () => {
  expect(valueOf(rows[0]!, "title")).toBe("Post 1");
  expect(valueOf(rows[1]!, "title")).toBe("Second post"); // the text's first line when untitled
  expect(valueOf(rows[0]!, "tags")).toEqual(["a", "b"]);
  expect(valueOf(rows[3]!, "type")).toBe("page");
  expect(valueOf(rows[3]!, "tags")).toBeUndefined();
  expect(valueOf(rows[3]!, STATUS)).toBe("Done");
  expect(columns(db).map((c) => c.id)).toContain(SCORE);
});

test("filters: options any or none, text ops, number and day ranges", () => {
  expect(matches(["a", "b"], { kind: "options", values: ["b"] })).toBe(true);
  expect(matches(["a"], { kind: "options", values: ["b"], op: "is not" })).toBe(true);
  expect(matches(true, { kind: "options", values: ["true"] })).toBe(true);
  expect(matches("Hello", { kind: "text", query: "ell" })).toBe(true);
  expect(matches("", { kind: "text", query: "", op: "is empty" })).toBe(true);
  expect(matches(4, { kind: "number", min: 2, max: 4 })).toBe(true);
  expect(matches(undefined, { kind: "number", min: 2 })).toBe(false);
  expect(matches("2026-03-01T00:00:00Z", { kind: "date", op: "from", from: "2026-02-15" })).toBe(true);
  const kept = filterRows(rows, { filters: [{ id: STATUS, value: { kind: "options", values: ["Done"] } }] });
  expect(kept.map((r) => r.key)).toEqual(["bookmark:db-test:1", "page:p1"]);
  expect(filterRows(rows, {}, "second").length).toBe(1);
});

test("sorting puts empty values last both ways; grouping follows options, then the rest, then none", () => {
  expect(sortRows(rows, [{ id: SCORE, desc: true }]).map((r) => valueOf(r, SCORE))).toEqual([5, 3, 1, undefined]);
  expect(sortRows(rows, [{ id: SCORE, desc: false }]).map((r) => valueOf(r, SCORE))).toEqual([1, 3, 5, undefined]);
  const status = columns(db).find((c) => c.id === STATUS)!;
  expect(groupRows(rows, status).map((g) => [g.key, g.rows.length])).toEqual([["Doing", 1], ["Done", 2], ["", 1]]);
  expect(groupRows(rows, status, ["Done"]).map((g) => g.key)).toEqual(["Doing", ""]);
  // A row with two tags is in both groups.
  const tags = columns(db).find((c) => c.id === "tags")!;
  expect(groupRows(rows, tags).map((g) => [g.key, g.rows.length])).toEqual([["a", 1], ["b", 2], ["", 2]]);
  expect(boardGroup(db, { id: "v", name: "B", layout: "board" })).toBe(STATUS);
});

test("colours and charts", () => {
  const rules = [{ id: "r", property: STATUS, value: { kind: "options" as const, values: ["Done"] }, color: "green" as const }];
  expect(colorOf(rows[0]!, rules)).toBe("green");
  expect(colorOf(rows[2]!, rules)).toBeUndefined();
  const status = columns(db).find((c) => c.id === STATUS)!;
  expect(chartData(rows, status)).toEqual([{ key: "Doing", value: 1 }, { key: "Done", value: 2 }, { key: "", value: 1 }]);
  expect(chartData(rows, status, { property: SCORE, agg: "sum" })).toEqual([{ key: "Doing", value: 5 }, { key: "Done", value: 3 }, { key: "", value: 1 }]);
  const view: DbView = { id: "v", name: "V", layout: "table", filters: [{ id: SCORE, value: { kind: "number", min: 2 } }], sort: [{ id: SCORE, desc: false }] };
  expect(viewRows(rows, view).map((r) => valueOf(r, SCORE))).toEqual([3, 5]);
});

test("a library source's filters read as the server's query", () => {
  expect(libraryQuery([{ plugin: "x", collection: "Likes" }, { tag: "a" }, { tag: "b", not: true }, { posted: "2026-01-01.." }])).toEqual({
    scope: ["x/Likes"], notScope: undefined, tag: ["a"], notTag: ["b"], author: undefined, authorHas: undefined, posted: "2026-01-01..", saved: undefined, media: undefined, status: undefined,
  });
});

const server = serve({ index: { search: async () => [] } } as unknown as Deps, 0);
afterAll(() => server.stop());
const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(server.url + path, { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
  return { status: res.status, json: await res.json() };
};

test("a database is a page: made with a table view, its database saved whole, refused on other pages", async () => {
  const made: Page = (await call("POST", "/api/pages", { kind: "database", title: "Reading" })).json;
  expect(made.kind).toBe("database");
  expect(made.database!.views).toHaveLength(1);
  expect((await call("GET", "/api/pages")).json.find((p: Page) => p.id === made.id)).not.toHaveProperty("database");
  const next = { ...made.database!, properties: [{ id: "s", name: "Status", type: "select", options: [{ value: "Done", color: "green" }] }], values: { "page:x": { s: "Done" } } };
  const saved: Page = (await call("PATCH", `/api/pages/${made.id}`, { database: next })).json;
  expect(saved.database!.properties[0]!.name).toBe("Status");
  expect(saved.revision).toBe(made.revision); // a database edit alone leaves the document's revision, so a title save in flight lands
  expect((await call("PATCH", `/api/pages/${made.id}`, { database: { ...next, views: [] } })).status).toBe(400);
  expect((await call("PATCH", `/api/pages/${made.id}`, { database: { ...next, bogus: 1 } })).status).toBe(400);
  const plain: Page = (await call("POST", "/api/pages", { title: "Plain" })).json;
  expect((await call("PATCH", `/api/pages/${plain.id}`, { database: next })).status).toBe(400);
  // A database shown in a page is a reference to it, so it links back.
  await call("PATCH", `/api/pages/${plain.id}`, { markdown: `![[page:${made.id}|${made.database!.views[0]!.id}]]` });
  expect((await call("GET", `/api/pages?page=${made.id}`)).json.map((p: Page) => p.id)).toEqual([plain.id]);
  pages.delete(made.id);
  pages.delete(plain.id);
});

test("query_database reads rows from sources, added bookmarks and child pages, as a view filters them", async () => {
  const [a, b, c] = [mark(4, { tags: ["db-test-keep"] }), mark(5, { tags: ["db-test-keep"] }), mark(6)];
  for (const m of [a, b, c]) store.saveBookmark(m, { account: m.accountId, plugin: m.plugin, collection: "Added" });
  const view: DbView = { id: "only-done", name: "Done", layout: "table", filters: [{ id: "s", value: { kind: "options", values: ["Done"] } }] };
  const made = pages.create({ kind: "database", title: "Q", database: { ...newDatabase(), views: [newDatabase().views[0]!, view] } });
  const child = pages.create({ parentId: made.id, title: "Child page" });
  pages.update(made.id, {
    database: {
      ...made.database!,
      sources: [{ id: "src", kind: "library", filters: [{ tag: "db-test-keep" }] }],
      items: [c.id],
      removed: [b.id],
      properties: [{ id: "s", name: "Status", type: "select" }],
      values: { [`bookmark:${a.id}`]: { s: "Done" }, [`page:${child.id}`]: { s: "Done" } },
    },
  });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(keyed(server.url));
  const tool = async (args: Record<string, unknown>) => JSON.parse(((await client.callTool({ name: "query_database", arguments: args })) as any).content[0].text);
  const everything = await tool({ id: made.id });
  expect(everything.rows.map((r: { id: string }) => r.id)).toEqual([a.id, c.id, child.id]); // b was taken out
  const done = await tool({ id: made.id, view: "only-done" });
  expect(done.rows.map((r: { id: string; values: Record<string, unknown> }) => [r.id, r.values.Status])).toEqual([[a.id, "Done"], [child.id, "Done"]]);
  const add = () => client.callTool({ name: "upsert_database_rows", arguments: { id: made.id, databaseRevision: 1, rows: [{ bookmarkId: b.id, values: { s: "Done" } }] } });
  expect((await add()).isError).toBeFalsy();
  expect((await add()).isError).toBe(true);
  expect((await tool({ id: made.id, view: "only-done" })).rows.map((r: { id: string }) => r.id)).toEqual([b.id, a.id, child.id]);
  // Names that collide, even with another's "Name (id)" form, each keep their own key.
  pages.update(made.id, {
    database: {
      ...pages.get(made.id).database!,
      properties: [{ id: "s", name: "Status", type: "select" }, { id: "x", name: "Note", type: "text" }, { id: "y", name: "Note", type: "text" }, { id: "z", name: "Note (x)", type: "text" }],
      values: { [`page:${child.id}`]: { s: "Done", x: "one", y: "two", z: "three" } },
    },
  });
  const named = (await tool({ id: made.id })).rows.find((r: { id: string }) => r.id === child.id).values;
  expect(Object.values(named).filter((v) => ["one", "two", "three"].includes(v as string)).toSorted()).toEqual(["one", "three", "two"]);
  await client.close();
  pages.delete(made.id);
  for (const m of [a, b, c]) store.deleteBookmark(m);
});

test("an untouched checkbox reads unchecked: it filters, groups and colours as one", () => {
  const withBox: Database = { ...newDatabase(), properties: [{ id: "box", name: "Done", type: "checkbox" }], values: { "page:a": { box: true } } };
  const list = ["a", "b"].map((id) => pageRow(id, id, rowValues(withBox, `page:${id}`)));
  expect(filterRows(list, { filters: [{ id: "box", value: { kind: "options", values: ["false"] } }] }).map((r) => r.key)).toEqual(["page:b"]);
});

test("a database save names the copy it changed: an older one is refused, a title save in between still lands", async () => {
  const made = pages.create({ kind: "database", title: "Versions" });
  const first = (await call("PATCH", `/api/pages/${made.id}`, { database: made.database, databaseRevision: 0 })).json as Page;
  expect(first.databaseRevision).toBe(1);
  expect((await call("PATCH", `/api/pages/${made.id}`, { database: made.database, databaseRevision: 0 })).status).toBe(409);
  expect((await call("PATCH", `/api/pages/${made.id}`, { title: "Renamed", revision: made.revision })).status).toBe(200);
  pages.delete(made.id);
});

test("a connection reads a database without hidden pages or, without bookmark access, bookmarks; its edit keeps them", () => {
  const made = pages.create({ kind: "database", title: "Masked" });
  const open = pages.create({ parentId: made.id, title: "Open" });
  const secret = pages.create({ parentId: made.id, title: "Secret" });
  pages.update(secret.id, { private: true });
  const other = pages.create({ kind: "database", title: "Hidden source" });
  pages.update(other.id, { private: true });
  pages.update(made.id, {
    database: {
      ...made.database!,
      sources: [{ id: "lib", kind: "library", filters: [] }, { id: "db", kind: "database", database: other.id }],
      items: ["x:1"],
      values: { [`page:${open.id}`]: { s: "a" }, [`page:${secret.id}`]: { s: "b" }, "bookmark:x:1": { s: "c" } },
    },
  });
  const ai = { bookmarks: { read: false, create: false, edit: false }, notes: { read: true, create: true, edit: true, delete: false }, admin: false };
  const read = pages.get(made.id, ai);
  expect(read.database!.sources).toEqual([]);
  expect(read.database!.items).toEqual([]);
  expect(Object.keys(read.database!.values)).toEqual([`page:${open.id}`]);
  expect(() => pages.update(made.id, { database: read.database }, ai)).toThrow(); // names no databaseRevision
  pages.update(made.id, { database: { ...read.database!, values: { [`page:${open.id}`]: { s: "z" } } }, databaseRevision: read.databaseRevision, databaseMask: read.databaseMask }, ai);
  const stored = pages.get(made.id).database!;
  expect(stored.values).toEqual({ [`page:${open.id}`]: { s: "z" }, [`page:${secret.id}`]: { s: "b" }, "bookmark:x:1": { s: "c" } });
  expect(stored.sources.map((s) => s.id).sort()).toEqual(["db", "lib"]);
  expect(stored.items).toEqual(["x:1"]);
  // A type change made through the connection converts the values it couldn't see as well.
  pages.update(made.id, { database: { ...stored, properties: [{ id: "s", name: "S", type: "select" }] } });
  const again = pages.get(made.id, ai);
  pages.update(made.id, { database: { ...again.database!, properties: [{ id: "s", name: "S", type: "multi" }] }, databaseRevision: again.databaseRevision, databaseMask: again.databaseMask }, ai);
  expect(pages.get(made.id).database!.values[`page:${secret.id}`]).toEqual({ s: ["b"] });
  pages.delete(made.id);
  pages.delete(other.id);
});

test("changing a property's type carries each value over or drops it, and a choice property gains options for them", () => {
  const db: Database = {
    ...newDatabase(),
    properties: [{ id: "p", name: "Kind", type: "text" }],
    values: { "page:a": { p: "Essay" }, "page:b": { p: "" }, "page:c": { other: 1 } },
  };
  const multi = retype(db, "p", "multi");
  expect(multi.values["page:a"]).toEqual({ p: ["Essay"] });
  expect(multi.values["page:b"]).toEqual({});
  expect(multi.values["page:c"]).toEqual({ other: 1 });
  expect(multi.properties[0]).toMatchObject({ type: "multi", options: [{ value: "Essay" }] });
  expect(retype(multi, "p", "select").values["page:a"]).toEqual({ p: "Essay" });
  expect(retype(multi, "p", "number").values["page:a"]).toEqual({});
  expect(convertValue("12", "number")).toBe(12);
  expect(convertValue(["a", "b"], "text")).toBe("a, b");
  expect(convertValue(true, "select")).toBeUndefined();
  expect(convertValue("x".repeat(1500), "multi")).toEqual(["x".repeat(200)]); // an option name holds 200 characters
  expect(convertValue("y".repeat(300), "select")).toBe("y".repeat(200));
  expect(convertValue("2026-03-17", "date")).toBe("2026-03-17");
  expect(convertValue("03/17/2026", "date")).toBe("2026-03-17");
  expect(convertValue("2026-03-17T09:00:00Z", "date")).toBe("2026-03-17");
  expect(convertValue("not a date", "date")).toBeUndefined();
});

test("a database takes timeline views and every chart type", async () => {
  const made = pages.create({ kind: "database", title: "Plans" });
  const views = [
    ...made.database!.views,
    { id: "t", name: "Timeline", layout: "timeline" as const, timeline: { start: "saved", zoom: "quarter" as const } },
    ...(["bar", "hbar", "line", "area", "pie", "donut"] as const).map((type) => ({ id: type, name: type, layout: "chart" as const, chart: { type, x: "type" } })),
  ];
  const res = await call("PATCH", `/api/pages/${made.id}`, { database: { ...made.database, views }, databaseRevision: 0 });
  expect(res.status).toBe(200);
  expect((res.json as Page).database!.views).toHaveLength(8);
  pages.delete(made.id);
});

test("a connection's edit made while part of a database was hidden is refused once that part is shown", () => {
  const made = pages.create({ kind: "database", title: "Shown later" });
  const kid = pages.create({ parentId: made.id, title: "Kept" });
  pages.update(kid.id, { private: true });
  pages.update(made.id, { database: { ...made.database!, values: { [`page:${kid.id}`]: { s: "keep me" } } } });
  const ai = { bookmarks: { read: true, create: false, edit: false }, notes: { read: true, create: true, edit: true, delete: false }, admin: false };
  const read = pages.get(made.id, ai);
  expect(read.databaseMask).toBeTruthy();
  pages.update(kid.id, { private: false });
  expect(() => pages.update(made.id, { database: read.database, databaseRevision: read.databaseRevision, databaseMask: read.databaseMask }, ai)).toThrow(/changed since it was read/);
  expect(pages.get(made.id).database!.values[`page:${kid.id}`]).toEqual({ s: "keep me" });
  pages.delete(made.id);
});

test("databases that read each other are built once each and stop at the loop", async () => {
  const a = pages.create({ kind: "database", title: "Loop A" });
  const b = pages.create({ kind: "database", title: "Loop B" });
  const many = (other: string) => Array.from({ length: 50 }, (_, i) => ({ id: `s${i}`, kind: "database" as const, database: other }));
  pages.update(a.id, { database: { ...a.database!, sources: many(b.id) } });
  pages.update(b.id, { database: { ...b.database!, sources: many(a.id) } });
  let finds = 0;
  const started = Date.now();
  expect(await databaseRows(a.id, undefined, async () => (finds++, []))).toEqual([]);
  expect(Date.now() - started).toBeLessThan(2000);
  expect(finds).toBe(0);
  pages.delete(a.id);
  pages.delete(b.id);
});

test("a database arriving from elsewhere is checked for its shape before anything reads it", () => {
  const ok = newDatabase();
  expect(isDatabase(ok)).toBe(true);
  expect(isDatabase({ ...ok, removed: "x" })).toBe(false);
  expect(isDatabase({ ...ok, items: [1] })).toBe(false);
  expect(isDatabase({ ...ok, views: [] })).toBe(false);
  expect(isDatabase({ ...ok, values: { "page:a": { p: { nested: true } } } })).toBe(false);
  expect(isDatabase(null)).toBe(false);
  const view = ok.views[0]!;
  const full: Database = {
    ...ok,
    sources: [{ id: "s", kind: "library", filters: [{ tag: "reading" }, { tag: "done", not: true }], q: "x", limit: 20 }, { id: "d", kind: "database", database: "other" }],
    properties: [{ id: "p", name: "Status", type: "select", options: [{ value: "Doing", color: "blue" }] }],
    views: [{
      ...view, filters: [{ id: "p", value: { kind: "options", values: ["Doing"] } }], sort: [{ id: "saved", desc: true }],
      widths: { title: 200 }, lines: { title: "wrap" }, colors: [{ id: "c", property: "p", value: { kind: "text", query: "a" }, color: "red" }],
      chart: { type: "pie", x: "p" }, timeline: { start: "saved", zoom: "month", table: true }, hidden: ["tags"],
    }],
  };
  expect(isDatabase(full)).toBe(true);
  const bad = (patch: Record<string, unknown>) => isDatabase({ ...full, views: [{ ...full.views[0], ...patch }] });
  expect(bad({ filters: "x" })).toBe(false);
  expect(bad({ filters: [{ id: "p", value: { kind: "options", values: "Doing" } }] })).toBe(false);
  expect(bad({ sort: [{ id: "p", desc: "yes" }] })).toBe(false);
  expect(bad({ hidden: "tags" })).toBe(false);
  expect(bad({ widths: { title: "wide" } })).toBe(false);
  expect(bad({ lines: { title: 3 } })).toBe(false);
  expect(bad({ colors: [{ id: "c", property: "p", value: null, color: "red" }] })).toBe(false);
  expect(bad({ chart: "pie" })).toBe(false);
  expect(bad({ timeline: { zoom: "month" } })).toBe(false);
  expect(bad({ layout: "bogus" })).toBe(false);
  expect(bad({ chart: { type: "radar", x: "p" } })).toBe(false);
  expect(isDatabase({ ...full, sources: [{ id: "s", kind: "library", filters: "x" }] })).toBe(false);
  expect(isDatabase({ ...full, sources: [{ id: "s", kind: "library", filters: [{ tag: 3 }] }] })).toBe(false);
  expect(isDatabase({ ...full, properties: [{ id: "p", name: "S", type: "select", options: "x" }] })).toBe(false);
});

test("an unsaved draft is made again on a newer copy: only what it changed, keeping what was saved meanwhile", () => {
  const base: Database = { ...newDatabase(), items: ["a"], values: { "page:x": { p: "one", q: "keep" } } };
  const draft: Database = { ...base, items: ["a", "b"], values: { "page:x": { p: "two", q: "keep" } }, views: [...base.views, { id: "v2", name: "Board", layout: "board" }] };
  const current: Database = { ...base, items: ["a", "c"], values: { "page:x": { p: "one", q: "changed elsewhere" }, "page:y": { p: "new" } } };
  const out = rebase(base, draft, current);
  expect(out.items).toEqual(["a", "c", "b"]);
  expect(out.values).toEqual({ "page:x": { p: "two", q: "changed elsewhere" }, "page:y": { p: "new" } });
  expect(out.views.map((v) => v.id)).toEqual([...base.views.map((v) => v.id), "v2"]);
  // A draft that already arrived changes nothing.
  expect(rebase(base, draft, draft)).toEqual(draft);
  // Within one view, only the fields the draft changed: a sort set elsewhere stays beside the draft's new width.
  const v = base.views[0]!;
  const merged = rebase(base, { ...base, views: [{ ...v, widths: { title: 300 } }] }, { ...base, views: [{ ...v, sort: [{ id: "title", desc: true }] }] });
  expect(merged.views[0]).toMatchObject({ widths: { title: 300 }, sort: [{ id: "title", desc: true }] });
});

test("a draft that may already have been saved leaves a cell changed since as it is", () => {
  // A window saved Todo to Doing as it closed, and another then set Done: reopening must not bring Doing back.
  const base: Database = { ...newDatabase(), values: { "page:x": { s: "Todo", n: "a" } } };
  const draft: Database = { ...base, values: { "page:x": { s: "Doing", n: "b" } } };
  const current: Database = { ...base, values: { "page:x": { s: "Done", n: "a" } } };
  expect(rebase(base, draft, current, { keep: true }).values).toEqual({ "page:x": { s: "Done", n: "b" } });
  expect(rebase(base, draft, current).values).toEqual({ "page:x": { s: "Doing", n: "b" } });
  const v = base.views[0]!;
  const named = { ...base, views: [{ ...v, name: "Mine" }] };
  expect(rebase(base, named, { ...base, views: [{ ...v, name: "Theirs" }] }, { keep: true }).views[0]!.name).toBe("Theirs");
  expect(rebase(base, named, { ...base, views: [] }, { keep: true }).views).toEqual([]);
});

test("a database of long, odd and empty content saves, and every view's filters, sort, groups and charts run over it", () => {
  for (const b of HOSTILE_BOOKMARKS) store.saveBookmark(b, { account: b.accountId, plugin: b.plugin, collection: "Added" });
  const made = pages.create({ kind: "database", title: "Stress" });
  const kids = HOSTILE_TITLES.map((title) => pages.create({ parentId: made.id, title }));
  const db = hostileDatabase(kids.map((k) => k.id));
  expect(isDatabase(db)).toBe(true);
  pages.update(made.id, { database: db, databaseRevision: made.databaseRevision });
  const saved = pages.get(made.id).database!;
  const rows: DbRow[] = [
    ...HOSTILE_BOOKMARKS.map((b): DbRow => ({ key: `bookmark:${b.id}`, kind: "bookmark", bookmark: b as never, values: rowValues(saved, `bookmark:${b.id}`) })),
    ...kids.map((k): DbRow => ({ key: `page:${k.id}`, kind: "page", page: k as never, values: rowValues(saved, `page:${k.id}`) })),
  ];
  const cols = columns(saved);
  for (const view of saved.views) {
    const shown = viewRows(rows, { ...view, filters: [{ id: "sel", value: { kind: "options", values: [saved.properties[0]!.options![0]!.value] } }], sort: cols.map((c) => ({ id: c.id, desc: false })) }, "ب");
    expect(Array.isArray(shown)).toBe(true);
    for (const c of cols) expect(() => groupRows(rows, c)).not.toThrow();
    if (view.chart) expect(() => chartData(rows, cols.find((c) => c.id === view.chart!.x)!, view.chart!.y)).not.toThrow();
  }
  for (const c of cols) for (const type of ["text", "number", "select", "multi", "date", "checkbox", "url"] as const) for (const r of rows) expect(() => convertValue(valueOf(r, c.id), type)).not.toThrow();
  for (const k of kids) pages.delete(k.id);
  pages.delete(made.id);
  for (const b of HOSTILE_BOOKMARKS) store.deleteBookmark(b);
});

test("a database too big for Device Sync to carry is refused before it is saved, and long bookmark ids sync", () => {
  const made = pages.create({ kind: "database", title: "Huge" });
  const huge = { ...made.database!, values: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`page:${i}`, { t: "x".repeat(90_000) }])) };
  expect(() => pages.update(made.id, { database: huge, databaseRevision: made.databaseRevision })).toThrow(/too big to sync/);
  expect(pages.get(made.id).database!.values).toEqual({});
  // A web bookmark's id is its URL, which can run past a thousand characters.
  const long = "web:https://example.com/" + "a".repeat(3000);
  expect(isDatabase({ ...made.database!, items: [long], removed: [long] })).toBe(true);
  expect(isDatabase({ ...made.database!, edits: ["0000000000000001-x"] })).toBe(true);
  expect(isDatabase({ ...made.database!, edits: "no" })).toBe(false);
});

test("untagged takes a bookmark saved before bookmarks had a tags field", () => {
  store.saveBookmark(mark(7, { accountId: "legacy-tags", tags: [] }), { account: "legacy-tags", plugin: "web", collection: "Added" });
  store.saveBookmark(mark(8, { accountId: "legacy-tags", tags: ["kept"] }), { account: "legacy-tags", plugin: "web", collection: "Added" });
  sqlite.query("UPDATE bookmarks SET doc=json_remove(doc,'$.tags') WHERE id=?").run("db-test:7");
  expect(store.bookmarks({ accountId: "legacy-tags", untagged: true }).map((b) => b.id)).toEqual(["db-test:7"]);
  store.deleteAccount("legacy-tags"); // every test file shares one store, and links.test.ts counts the web bookmarks
});

test("a source's collection names its platform, and a property can't take a built-in column's id", async () => {
  const made: Page = (await call("POST", "/api/pages", { kind: "database", title: "Ids" })).json;
  const save = (database: Database) => call("PATCH", `/api/pages/${made.id}`, { database, databaseRevision: made.databaseRevision });
  const db = made.database!;
  expect((await save({ ...db, sources: [{ id: "s", kind: "library", filters: [{ collection: "Big" }] }] })).status).toBe(400);
  expect((await save({ ...db, properties: [{ id: "status", name: "Status", type: "select" }] })).status).toBe(400);
  expect((await save({ ...db, sources: [{ id: "s", kind: "library", filters: [{ plugin: "web", collection: "Big" }] }], properties: [{ id: "st", name: "Status", type: "select" }] })).status).toBe(200);
});

test("a hand-added bookmark id saves only when it is short enough to sync", async () => {
  const made: Page = (await call("POST", "/api/pages", { kind: "database", title: "Long ids" })).json;
  const save = (id: string) => call("PATCH", `/api/pages/${made.id}`, { database: { ...made.database!, items: [id] }, databaseRevision: made.databaseRevision });
  expect((await save("web:" + "a".repeat(8100))).status).toBe(400);
  expect((await save("web:" + "a".repeat(7900))).status).toBe(200);
});
