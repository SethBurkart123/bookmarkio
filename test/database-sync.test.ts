// Two devices that change one database while apart both keep their edits once they sync, whichever syncs first: the relay keeps
// only the later copy, so the device whose copy lost merges its edits into the winner and sends the result on.
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import type { Database as PageDatabase, Page } from "../src/contracts";
import { Replica, type Change } from "../src/device-sync/replica";
import { isDatabase } from "../sync-server/page-model";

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
  const bookmark = (externalId: string) => {
    const id = `web:${externalId}`;
    db.query("INSERT INTO bookmarks VALUES (?,?,?,?,?)").run(id, "web", "web", now, JSON.stringify({ id, accountId: "web", plugin: "web", externalId, url: "https://example.com/", text: "", savedAt: now, tags: [], collections: [], attachments: [], meta: {} }));
    return id;
  };
  return { replica, page, save, edit, bookmark };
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

test("the longest bookmark id a database saves still fits the relay's limits once it is written as the wire's id", () => {
  const one = device();
  // The longest the app takes: written as JSON, 8,000 characters.
  const id = one.bookmark("a".repeat(8000 - JSON.stringify("web:").length));
  expect(JSON.stringify(id).length).toBe(8000);
  one.save({ ...start, database: { ...database(), items: [id], values: { [`bookmark:${id}`]: { s: "Todo" } } } });
  const sent = one.replica.outbound().find((c) => c.entity === "page" && c.field === "database")!;
  const db = sent.value as PageDatabase;
  expect(db.items[0]).not.toBe(id); // the wire's own id
  expect(db.items[0]!.length).toBeLessThanOrEqual(8192); // a bookmark change's id on the relay
  expect(isDatabase(db)).toBe(true);
});

test("the relay takes a database holding the longest bookmark id the app saves, with the bookmark itself", async () => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(join(tmpdir(), "bookmarkio-database-ids-"));
  const relay = Bun.spawn([process.execPath, "sync-server/index.ts"], {
    env: { ...process.env, HOST: "127.0.0.1", PORT: "0", SYNC_DATABASE: join(dir, "relay.db"), SYNC_PUBLIC_ORIGIN: "https://library.example", SYNC_REGISTRATION: "open" },
    stdout: "pipe", stderr: "inherit",
  });
  try {
    const line = await relay.stdout.getReader().read();
    const base = new TextDecoder().decode(line.value).match(/http:\/\/127\.0\.0\.1:\d+/)![0];
    const post = (path: string, data: unknown, headers: Record<string, string> = {}) =>
      fetch(base + path, { method: "POST", headers: { origin: "https://library.example", "content-type": "application/json", ...headers }, body: JSON.stringify(data) });
    const account = { email: "ids@example.org", password: "temporary-test-password" };
    expect((await post("/web/register", account)).status).toBe(200);
    const { token } = await (await post("/v1/login", account)).json();

    const one = device();
    const id = one.bookmark("a".repeat(8000 - JSON.stringify("web:").length));
    one.save({ ...start, database: { ...database(), items: [id], removed: [id], values: { [`bookmark:${id}`]: { s: "Todo" } } } });
    const changes = one.replica.outbound(1000);
    expect(changes.some((c) => c.entity === "bookmark")).toBe(true);
    const res = await post("/v1/exchange", { cursor: 0, changes }, { authorization: "Bearer " + token });
    expect(res.status).toBe(200);
  } finally {
    relay.kill();
    await relay.exited;
    await rm(dir, { recursive: true, force: true });
  }
});
