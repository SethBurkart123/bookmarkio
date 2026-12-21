// Two devices that change one database while apart both keep their edits once they sync, whichever syncs first: the relay keeps
// only the later copy, so the device whose copy lost merges its edits into the winner and sends the result on.
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import type { Database as PageDatabase, Page } from "../src/contracts";
import { Replica, type Change } from "../src/device-sync/replica";

function device() {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE bookmarks (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, plugin TEXT NOT NULL, saved_at TEXT NOT NULL, doc TEXT NOT NULL);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE smart_views (id TEXT PRIMARY KEY, name TEXT NOT NULL, query TEXT NOT NULL);
    CREATE TABLE custom_collections (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE pending_tag_deletions (name TEXT PRIMARY KEY);
    CREATE TABLE deleted_bookmarks (id TEXT PRIMARY KEY, wire TEXT NOT NULL, deleted_at INTEGER NOT NULL);
    CREATE TABLE memberships (bookmark TEXT NOT NULL, account TEXT NOT NULL, plugin TEXT NOT NULL, collection TEXT NOT NULL, folder TEXT NOT NULL DEFAULT '');
    CREATE TABLE pages (id TEXT PRIMARY KEY, doc TEXT NOT NULL);`);
  const replica = new Replica(db);
  const page = () => JSON.parse(db.query<{ doc: string }, []>("SELECT doc FROM pages").get()!.doc) as Page;
  const save = (p: Page) => db.query("INSERT OR REPLACE INTO pages VALUES (?,?)").run(p.id, JSON.stringify(p));
  const edit = (change: (d: PageDatabase) => void) => {
    const p = page();
    change(p.database!);
    save(p);
  };
  return { replica, page, save, edit };
}

/** The relay as it stores fields: the later stamp wins, and an exchange returns what changed since the device's cursor. */
function relay() {
  const rows = new Map<string, Change & { seq: number }>();
  let seq = 0;
  return (d: ReturnType<typeof device>) => {
    for (let round = 0; round < 5; round++) {
      const sent = d.replica.outbound();
      for (const c of sent) {
        const key = JSON.stringify([c.entity, c.id, c.field]);
        const had = rows.get(key);
        if (!had || c.stamp > had.stamp) rows.set(key, { ...c, seq: ++seq });
      }
      const cursor = d.replica.cursor;
      const received = [...rows.values()]
        .filter((r) => r.seq > cursor && !sent.some((c) => c.entity === r.entity && c.id === r.id && c.field === r.field && c.stamp === r.stamp))
        .sort((a, b) => a.seq - b.seq)
        .map(({ seq: _, ...c }) => c);
      d.replica.apply(sent, received, seq);
      if (!d.replica.pending()) return;
    }
  };
}

const database = (): PageDatabase => ({
  sources: [],
  items: [],
  properties: [{ id: "s", name: "Status", type: "text" }, { id: "n", name: "Notes", type: "text" }],
  values: { "page:a": { s: "Todo", n: "first" } },
  views: [{ id: "t", name: "Table", layout: "table" }],
});
const now = new Date().toISOString();
const start: Page = { id: "db", kind: "database", title: "Reading", markdown: "", position: 0, createdAt: now, updatedAt: now, revision: 1, database: database(), databaseRevision: 0 };

for (const first of ["older", "newer"] as const) {
  test(`edits made apart on two devices both survive when the ${first} edit syncs first`, async () => {
    const exchange = relay();
    const one = device();
    const two = device();
    one.save(start);
    exchange(one);
    exchange(two);
    expect(two.page().database).toEqual(database());

    // Apart: one changes a cell and adds a view; two changes another cell, a little later.
    one.edit((d) => {
      d.values["page:a"]!.s = "Done";
      d.views.push({ id: "b", name: "Board", layout: "board" });
    });
    one.replica.captureBatch();
    await Bun.sleep(5);
    two.edit((d) => (d.values["page:a"]!.n = "second"));
    two.replica.captureBatch();

    const [a, b] = first === "older" ? [one, two] : [two, one];
    exchange(a);
    exchange(b);
    exchange(a);
    exchange(b);

    for (const d of [one, two]) {
      const db = d.page().database!;
      expect(db.values["page:a"]).toEqual({ s: "Done", n: "second" });
      expect(db.views.map((v) => v.id)).toEqual(["t", "b"]);
      expect(db).not.toHaveProperty("edits");
    }
  });
}

test("a copy that already holds this device's edit replaces it, so a later undo elsewhere sticks", async () => {
  const exchange = relay();
  const one = device();
  const two = device();
  one.save(start);
  exchange(one);
  exchange(two);
  one.edit((d) => (d.values["page:a"]!.s = "Done"));
  exchange(one);
  exchange(two);
  expect(two.page().database!.values["page:a"]!.s).toBe("Done");
  await Bun.sleep(5);
  two.edit((d) => (d.values["page:a"]!.s = "Todo"));
  exchange(two);
  exchange(one);
  expect(one.page().database!.values["page:a"]!.s).toBe("Todo");
  expect(two.page().database!.values["page:a"]!.s).toBe("Todo");
});
