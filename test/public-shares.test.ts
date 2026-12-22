import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DOMParser } from "linkedom";
import { publicationStore } from "../sync-server/publications";

let dir: string, base: string, owner: string, other: string, proc: Bun.Subprocess;
const legacy = "existing-library-link";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+javsAAAAASUVORK5CYII=", "base64");
const hash = new Bun.CryptoHasher("sha256").update(png).digest("hex");
function request(path: string, method = "GET", body?: unknown, token?: string) {
  const headers = new Headers({ "content-type": "application/json", origin: base });
  if (token) headers.set("authorization", "Bearer " + token);
  return fetch(base + path, { method, headers, body: JSON.stringify(body) });
}
async function json(path: string, body: unknown, token?: string) {
  const res = await request(path, "POST", body, token);
  if (!res.ok) throw Error(await res.text());
  return res.json();
}
let counter = 0;
async function sync(entity: string, id: string, fields: Record<string, unknown>, token = owner) {
  const stamp = String(++counter).padStart(16, "0") + "-00000000-0000-4000-8000-000000000000";
  await json("/v1/exchange", { cursor: 0, changes: Object.entries(fields).map(([field, value]) => ({ entity, id, field, value, stamp })) }, token);
}
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "bookmarkio-shares-"));
  const file = join(dir, "relay.sqlite");
  const db = new Database(file, { create: true });
  db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL); CREATE TABLE shares (id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES users, plugin TEXT NOT NULL, collection TEXT NOT NULL, UNIQUE(owner,plugin,collection))");
  const credentials = { email: "owner@example.test", password: "test-share-password" };
  db.query("INSERT INTO users VALUES(1,?,?)").run(credentials.email, await Bun.password.hash(credentials.password));
  db.query("INSERT INTO shares VALUES(?,1,'reader','Fieldwork')").run(legacy);
  db.close();
  const child = Bun.spawn([process.execPath, "sync-server/index.ts"], {
    env: { ...process.env, PORT: "0", HOST: "127.0.0.1", SYNC_DATABASE: file, SYNC_REGISTRATION: "open" },
    stdout: "pipe", stderr: "inherit",
  });
  proc = child;
  const line = await child.stdout.getReader().read();
  base = new TextDecoder().decode(line.value).match(/http:\/\/127\.0\.0\.1:\d+/)![0];
  owner = (await json("/v1/login", credentials)).token;
  other = (await json("/v1/register", { ...credentials, email: "other@example.test" })).token;
});
afterAll(async () => {
  proc?.kill();
  await proc?.exited;
  if (dir) await rm(dir, { recursive: true, force: true });
});

test("an existing source link survives migration and follows live membership, note settings and revocation", async () => {
  const filing = 'filing:["profile","reader","Fieldwork",[]]';
  const title = "Rock & Roll <field notes>";
  const upload = await fetch(base + "/v1/blobs/" + hash, { method: "PUT", body: png, headers: { authorization: "Bearer " + owner } });
  expect(upload.ok).toBe(true);
  await sync("bookmark", "reading", { $alive: true, [filing]: true, title, note: "Personal annotation", plugin: "reader",
    url: "https://example.org/reading", attachments: [{ type: "image", sha256: hash }] });
  const path = "/s/" + legacy;
  const doc = await request(path);
  expect(doc.status).toBe(200);
  expect(doc.headers.get("content-security-policy")).toContain("default-src 'none'");
  const html = new DOMParser().parseFromString(await doc.text(), "text/html");
  expect(html.documentElement.textContent).toContain(title);
  expect(html.documentElement.textContent).not.toContain("Personal annotation");
  expect(html.querySelector("a[href='https://example.org/reading']")).toBeTruthy();
  expect(Buffer.from(await (await request(path + "/blob/" + hash)).arrayBuffer())).toEqual(png);
  const api = "/v1/shares/" + legacy;
  expect((await request(api, "PATCH", { includeNotes: true })).status).toBe(401);
  expect((await request(api, "PATCH", { includeNotes: true }, other)).ok).toBe(false);
  expect((await request(api, "PATCH", { includeNotes: true, slug: "fieldwork" }, owner)).ok).toBe(true);
  expect(await (await request("/s/fieldwork")).text()).toContain("Personal annotation");
  const feed = await request(path + "/rss.xml");
  expect(feed.status).toBe(200);
  const xml = await feed.text();
  const rss = new DOMParser().parseFromString(xml, "text/xml");
  expect(rss.querySelector("rss channel item title")?.textContent).toBe(title);
  expect(xml).not.toContain("Rock & Roll");
  await sync("bookmark", "reading", { [filing]: false });
  expect(await (await request(path)).text()).not.toContain("Personal annotation");
  expect((await request(path + "/blob/" + hash)).status).toBe(404);
  await sync("bookmark", "reading", { [filing]: true });
  expect((await request(path + "/blob/" + hash)).status).toBe(200);
  expect((await request(api, "DELETE", undefined, owner)).ok).toBe(true);
  for (const endpoint of [path, "/s/fieldwork", path + "/rss.xml", path + "/blob/" + hash]) expect((await request(endpoint)).status).toBe(404);
});

test("tag pages, feeds and images follow exact live membership in one account", async () => {
  const tag = "Field / Trip";
  const membership = "tag:" + tag;
  expect((await fetch(base + "/v1/blobs/" + hash, { method: "PUT", body: png, headers: { authorization: "Bearer " + owner } })).ok).toBe(true);
  const mark = { $alive: true, [membership]: true, title: "Estuary film", url: "https://example.org/estuary", attachments: [{ type: "image", sha256: hash }] };
  await sync("bookmark", "bird", mark);
  await sync("bookmark", "bird", { ...mark, title: "Other account's film" }, other);
  await sync("bookmark", "near-match", { ...mark, [membership]: null, ["tag:" + tag.toLowerCase()]: true, title: "Wrong case" });
  expect((await request("/v1/shares", "POST", { kind: "custom", targetId: tag }, owner)).status).toBe(400);
  const { id } = await json("/v1/shares", { kind: "tag", targetId: tag, slug: "field-trip" }, owner);
  const path = "/s/field-trip", feed = path + "/rss.xml", image = path + "/blob/" + hash;
  for (const url of [path, feed]) {
    const content = await (await request(url)).text();
    expect(content).toContain("Estuary film");
    expect(content).not.toContain("Other account");
    expect(content).not.toContain("Wrong case");
  }
  expect((await request(image)).headers.get("cache-control")).toBe("no-store");
  const badBytes = Bun.file(join(import.meta.dir, "fixtures/document.pdf"));
  const badHash = new Bun.CryptoHasher("sha256").update(await badBytes.bytes()).digest("hex");
  await fetch(base + "/v1/blobs/" + badHash, { method: "PUT", headers: { authorization: "Bearer " + owner }, body: badBytes });
  await sync("bookmark", "fake-image", { ...mark, title: "Mislabelled PDF", attachments: [{ type: "image", sha256: badHash }] });
  expect((await request(path + "/blob/" + badHash)).status).toBe(404);
  await sync("bookmark", "bird", { [membership]: null });
  expect(await (await request(feed)).text()).not.toContain("Estuary film");
  expect((await request(image)).status).toBe(404);
  await sync("bookmark", "bird", { [membership]: true });
  expect((await request(image)).status).toBe(200);
  await sync("bookmark", "bird", { $alive: false });
  expect((await request(image)).status).toBe(404);
  expect(await (await request(path)).text()).not.toContain("Estuary film");
  await sync("tag", tag, { $alive: false });
  await sync("tag", tag, { $alive: true });
  await sync("bookmark", "bird", { $alive: true });
  expect((await request("/v1/shares", "POST", { kind: "tag", targetId: tag, slug: "field-trip" }, owner)).status).toBe(409);
  const fresh = await json("/v1/shares", { kind: "tag", targetId: tag }, owner);
  expect((await request(fresh.url + "/blob/" + hash)).status).toBe(200);
  expect((await request("/v1/shares/" + fresh.id, "DELETE", undefined, owner)).ok).toBe(true);
  expect((await request(fresh.url + "/blob/" + hash)).status).toBe(404);
  for (const url of [path, feed, image, "/s/" + id]) expect((await request(url)).status).toBe(404);
});

test("retiring custom shares leaves their old public addresses unreachable", () => {
  const db = new Database(":memory:");
  try {
    db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY);
      CREATE TABLE changes (owner INTEGER, entity TEXT, field TEXT, id TEXT, value TEXT);
      CREATE TABLE shares (id TEXT PRIMARY KEY, owner INTEGER, kind TEXT, plugin TEXT, collection TEXT, targetId TEXT,
        title TEXT DEFAULT '', description TEXT DEFAULT '', slug TEXT DEFAULT '', includeNotes INTEGER DEFAULT 0);
      INSERT INTO shares (id,owner,kind,plugin,collection,targetId,slug) VALUES
        ('retired-id',1,'custom','','','old-list','old-list'),('surviving-id',2,'source','reader','Science','','science');`);
    const store = publicationStore(db);
    expect(store.list(1)).toEqual([]);
    for (const key of ["retired-id","old-list"]) {
      expect(store.lookup(key)).toBeNull();
      expect(() => store.update(2,"surviving-id",{ slug: key })).toThrow("Share slug already in use");
    }
    expect(store.lookup("science")?.id).toBe("surviving-id");
  } finally { db.close(); }
});

test("a page link follows ancestry and masks excluded references", async () => {
  const page = (id: string, data: Record<string, unknown> = {}) => sync("page", id, { $alive: true, title: id, kind: "page", ...data });
  await page("parent");
  await page("confidential-target", { private: true });
  expect((await request("/v1/shares", "POST", {kind:"page",targetId:"confidential-target"}, owner)).ok).toBe(false);
  await sync("bookmark", "embedded", { $alive:true, title:"Camera notebook", url:"https://example.org/camera", text:"Camera exposure", note:"Unpublished annotation" });
  await page("shared", { parentId: "parent", markdown: "Public observation. [[page:confidential-target|Secret alias]]\n\n![[bookmark:embedded]]" });
  const { id } = await json("/v1/shares", { kind: "page", targetId: "shared", slug: "observations" }, owner);
  const path = "/s/" + id;
  const publicPage = await (await request(path)).text();
  expect(publicPage).toContain("Public observation.");
  expect(publicPage).not.toContain("confidential-target");
  expect(publicPage).not.toContain("Secret alias");
  expect(publicPage).not.toContain("Unpublished annotation");
  const card = new DOMParser().parseFromString(publicPage,"text/html").querySelector("article a[href='https://example.org/camera']");
  expect(card).toBeTruthy();
  await page("another");
  expect((await request("/v1/shares", "POST", { kind: "page", targetId: "another", slug: "observations" }, owner)).status).toBe(409);
  await sync("page", "parent", { private: true });
  expect((await request(path)).status).toBe(404);
  await sync("page", "parent", { private: false, parentId: "shared" });
  expect((await request(path)).status).toBe(404);
  await sync("page", "parent", { parentId: null });
  expect((await request(path)).status).toBe(200);
});
