import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebsocketProvider } from "y-websocket";
import * as Y from "yjs";
import { fromBase64, toBase64 } from "../src/collab/store";
import { docMarkdown } from "../src/collab/markdown";
import { collabService } from "../sync-server/collab";
import { editText, textDocument } from "../sync-server/text";
import { createSyncServer } from "../sync-server/server";

test("an older app's text edit and live typing during the merge delay both survive", async () => {
  const dir = mkdtempSync(join(tmpdir(), "race-"));
  const sync = await createSyncServer({ database: join(dir, "s.sqlite"), port: 0, embedded: true });
  const post = async (path: string, body: unknown, token?: string) => (await fetch(sync.url + path, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) }, body: JSON.stringify(body) })).json();
  const { token } = await post("/v1/register", { email: "a@b.co", password: "correct horse battery" });
  const device = "22222222-2222-4222-8222-222222222222";
  const text = textDocument({}, "markdown");
  const now = new Date().toISOString();
  let n = Date.now();
  const s = () => String(++n).padStart(16, "0") + "-" + device;
  const st = s();
  await post("/v1/exchange", { cursor: 0, changes: [
    ...Object.entries({ $alive: true, title: "T", createdAt: now, updatedAt: now, position: 1 }).map(([field, value]) => ({ entity: "page", id: "p", field, value, stamp: st })),
    { entity: "page", id: "p", field: "markdown:" + device, value: editText(text, "Line one"), stamp: st },
  ] }, token);
  const doc = new Y.Doc();
  class S extends WebSocket { constructor(u: string | URL) { super(u, { headers: { authorization: "Bearer " + token } } as any); } }
  const p = new WebsocketProvider(sync.url.replace("http", "ws") + "/v1/collab", "p", doc, { WebSocketPolyfill: S as any, disableBc: true });
  await new Promise<void>((r) => p.once("sync", () => r()));
  const frag = doc.getXmlFragment("default");
  const para = new Y.XmlElement("paragraph"); para.insert(0, [new Y.XmlText("Live typing")]);
  frag.insert(frag.length, [para]);
  await Bun.sleep(100); // reached server, markdown not yet written (800 ms)
  await post("/v1/exchange", { cursor: 0, changes: [{ entity: "page", id: "p", field: "markdown:" + device, value: editText(text, "Line one, edited by old app"), stamp: s() }] }, token);
  await Bun.sleep(1500);

  p.destroy();
  await sync.stop();
  expect(docMarkdown(doc)).toContain("Live typing");
});

test("the empty line the editor adds after a table is not an edit; words typed there are", () => {
  let text = "| Day | Plan |\n| --- | --- |\n| 1 | Fushimi Inari |\n";
  const written: string[] = [];
  const collab = collabService(new Database(":memory:"), { legacyText: () => text, writeLegacy: (_owner, _page, markdown) => void written.push((text = markdown)) });
  const doc = new Y.Doc();
  Y.applyUpdate(doc, fromBase64(collab.sync(1, "p", {}, true).update));
  const line = new Y.XmlElement("paragraph");
  const send = (edit: () => void) => (edit(), collab.sync(1, "p", { update: toBase64(Y.encodeStateAsUpdate(doc)) }, true));
  send(() => doc.getXmlFragment("default").push([line]));
  expect(written).toEqual([]);
  send(() => line.insert(0, [new Y.XmlText("Bring cash")]));
  expect(written).toHaveLength(1);
  expect(text).toContain("Bring cash");
  collab.forget(1);
});

test("an edit that arrives as markdown lands whole in an open document that writes the same text another way", () => {
  let text = "Watch first:\n\nsnake_case_name [[later]]";
  const collab = collabService(new Database(":memory:"), { legacyText: () => text, writeLegacy: (_owner, _page, markdown) => void (text = markdown) });
  const doc = new Y.Doc();
  const receive = () => Y.applyUpdate(doc, fromBase64(collab.sync(1, "p", {}, true).update));
  receive();
  text = "Watch first:\n\n![[bookmark:some_case_id]]";
  // Typed elsewhere in the page before the edit was seen.
  const line = new Y.XmlElement("paragraph");
  line.insert(0, [new Y.XmlText("Typed here")]);
  doc.getXmlFragment("default").insert(0, [line]);
  collab.sync(1, "p", { update: toBase64(Y.encodeStateAsUpdate(doc)) }, true);
  expect(text).toBe("Typed here\n\nWatch first:\n\n![[bookmark:some_case_id]]");
  receive();
  expect(docMarkdown(doc)).toBe(text);
  collab.forget(1);
});

test("text merges keep both sides' separate edits, and put text that continues a line before new blocks", async () => {
  const { mergeText } = await import("../src/collab/markdown");
  expect(mergeText("A\nB\nC\nD\nE", "A1\nB\nC\nD\nE1", "A\nB\nC2\nD\nE")).toBe("A1\nB\nC2\nD\nE1");
  expect(mergeText("Milk", "Milk and bread", "Milk\n\nEggs\n\nCoffee")).toBe("Milk and bread\n\nEggs\n\nCoffee");
  expect(mergeText("Milk", "Milk\n\nEggs\n\nCoffee", "Milk and bread")).toBe("Milk and bread\n\nEggs\n\nCoffee");
  expect(mergeText("same", "same", "changed")).toBe("changed");
});

test("a server from before roles with several accounts promotes nobody until the operator names an admin", async () => {
  const { Database } = await import("bun:sqlite");
  const { userStore } = await import("../sync-server/users");
  const db = new Database(":memory:");
  db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, hash TEXT NOT NULL); CREATE TABLE sessions (digest TEXT PRIMARY KEY, owner INTEGER NOT NULL, expires INTEGER NOT NULL); CREATE TABLE changes (seq INTEGER PRIMARY KEY, owner INTEGER)");
  db.exec("INSERT INTO users VALUES (7,'mallory@example.com','x'),(9,'owner@example.com','x'); INSERT INTO changes (owner) VALUES (7)");
  userStore(db, {});
  expect(db.query("SELECT count(*) n FROM users WHERE role='admin'").get()).toEqual({ n: 0 });
  process.env.SYNC_ADMIN_EMAIL = "owner@example.com";
  try {
    userStore(db, {});
  } finally {
    delete process.env.SYNC_ADMIN_EMAIL;
  }
  expect(db.query("SELECT email FROM users WHERE role='admin'").all()).toEqual([{ email: "owner@example.com" }]);
});

test("the servers read and write every block the editor has: tables with blocks in cells, database embeds, raw HTML", async () => {
  const Y = await import("yjs");
  const { docMarkdown, setDocMarkdown } = await import("../src/collab/markdown");
  const page = [
    "| Day | Plan |",
    "| --- | --- |",
    "| Mon | Tram |",
    "",
    "<table>\n<tr>\n<td>\n\n- a list\n- in a cell\n\n</td>\n<td>\n\nPlain\n\n</td>\n</tr>\n</table>",
    "",
    "![[page:db-1|board]]",
    "",
    "<div>kept as written</div>",
  ].join("\n");
  const doc = new Y.Doc();
  setDocMarkdown(doc, page);
  const out = docMarkdown(doc);
  expect(out).toContain("| Mon | Tram |");
  expect(out).toContain("- a list");
  expect(out).toContain("<table>");
  expect(out).toContain("![[page:db-1|board]]");
  expect(out).toContain("<div>kept as written</div>");
  // And it reads back to the same text.
  const again = new Y.Doc();
  setDocMarkdown(again, out);
  expect(docMarkdown(again)).toBe(out);
});

test("on a hosted service the first sign-up is not made an admin", async () => {
  const { Database } = await import("bun:sqlite");
  const { userStore } = await import("../sync-server/users");
  const db = new Database(":memory:");
  db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, hash TEXT NOT NULL); CREATE TABLE sessions (digest TEXT PRIMARY KEY, owner INTEGER NOT NULL, expires INTEGER NOT NULL); CREATE TABLE changes (seq INTEGER PRIMARY KEY, owner INTEGER)");
  process.env.SYNC_BILLING = "enabled";
  try {
    expect(userStore(db, { registration: "open" }).admit(undefined)).toBe("member");
  } finally {
    delete process.env.SYNC_BILLING;
  }
  expect(userStore(db, { registration: "open" }).admit(undefined)).toBe("admin");
});
