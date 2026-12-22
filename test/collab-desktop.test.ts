// Two desktop apps and one sync server, as separate processes: an editor in each app types into the same page,
// sees the other's caret, keeps typing through a network drop, and the whole page converges everywhere.
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { WebsocketProvider } from "y-websocket";
import * as Y from "yjs";
import { docMarkdown } from "../src/collab/markdown";

const dir = await mkdtemp(join(tmpdir(), "bookmarkio-collab-desktop-"));
const children: Bun.Subprocess[] = [];
const providers: WebsocketProvider[] = [];
afterAll(async () => {
  for (const p of providers) p.destroy();
  for (const child of children) child.kill();
  await Promise.all(children.map((c) => c.exited));
  await rm(dir, { recursive: true, force: true });
});

async function start(args: string[], env: Record<string, string>) {
  const child = Bun.spawn([Bun.which("bun")!, ...args], { env: { ...Bun.env, ...env }, stdout: "pipe", stderr: "inherit" });
  children.push(child);
  let output = "";
  for await (const chunk of child.stdout) {
    output += new TextDecoder().decode(chunk);
    const address = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (address) return { url: address, child };
  }
  throw new Error("Service did not start: " + output);
}
const app = (name: string) =>
  start(["-e", 'import {outbound} from "./src/outbound"; outbound.allowPrivate=true; await import("./src/main");'], {
    BOOKMARKEST_HOME: join(dir, name),
    BOOKMARKEST_PLUGINS: resolve("plugins"),
    BOOKMARKEST_PORT: "0",
    BOOKMARKIO_SYNC_PORT: "0",
    BOOKMARKIO_COLLAB_IDLE_MS: "300", // pages nobody has open unload quickly, so background sync is what carries them
    NODE_ENV: "production",
  });
async function call(base: string, path: string, body?: unknown, method = body === undefined ? "GET" : "POST") {
  const res = await fetch(base + path, { method, headers: { "content-type": "application/json", origin: base }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) throw new Error(path + ": " + (await res.text()));
  return res.json();
}
async function until(check: () => boolean | Promise<boolean>, ms = 15_000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("Timed out");
    await Bun.sleep(25);
  }
}
/** An editor window in a desktop app: a y-websocket client of the app's own loopback server. */
function editor(base: string, page: string) {
  const doc = new Y.Doc();
  class Socket extends WebSocket {
    constructor(url: string | URL) {
      super(url, { headers: { origin: base } } as unknown as string[]);
    }
  }
  const provider = new WebsocketProvider(base.replace("http", "ws") + "/api/collab", encodeURIComponent(page), doc, { WebSocketPolyfill: Socket as typeof WebSocket, disableBc: true });
  providers.push(provider);
  const synced = new Promise<void>((done) => provider.once("sync", () => done()));
  return { doc, provider, synced, text: () => docMarkdown(doc) };
}
function type(doc: Y.Doc, text: string, block = 0) {
  const fragment = doc.getXmlFragment("default");
  while (fragment.length <= block) fragment.insert(fragment.length, [new Y.XmlElement("paragraph")]);
  const p = fragment.get(block) as Y.XmlElement;
  if (!p.length) p.insert(0, [new Y.XmlText()]);
  const t = p.get(0) as Y.XmlText;
  t.insert(t.length, text);
}

test("two desktop apps edit one page live through a sync server, with carets, and merge after a drop", async () => {
  const server = await start(["sync-server/index.ts"], { HOST: "127.0.0.1", PORT: "0", SYNC_DATABASE: join(dir, "sync.sqlite") });
  const [mac, laptop] = await Promise.all([app("mac"), app("laptop")]);

  // An existing page, written before either app was signed in, becomes a document without doubling its text.
  const page = await call(mac.url, "/api/pages", { title: "Trip plan", markdown: "# Lisbon\n\nBook the tram tour" });
  const login = { remote: server.url, email: "ada@example.test", password: "temporary-login-123", name: "Ada" };
  await call(mac.url, "/api/device-sync/connect", { ...login, register: true });
  expect((await call(mac.url, "/api/device-sync")).server).toEqual({ name: "Bookmarkio", live: true });
  await call(mac.url, "/api/device-sync/sync", {});
  await call(laptop.url, "/api/device-sync/connect", { ...login, register: false });
  await call(laptop.url, "/api/device-sync/sync", {});
  expect((await call(laptop.url, "/api/pages/" + page.id)).markdown).toBe("# Lisbon\n\nBook the tram tour");

  const a = editor(mac.url, page.id);
  const b = editor(laptop.url, page.id);
  await Promise.all([a.synced, b.synced]);
  expect(a.text()).toBe("# Lisbon\n\nBook the tram tour");
  expect(b.text()).toBe(a.text());

  // Live both ways, character by character.
  type(a.doc, " on Tuesday", 1);
  type(b.doc, "Pack light.", 2);
  await until(() => a.text() === b.text() && a.text().includes("Pack light.") && b.text().includes("on Tuesday"));

  // Carets cross apps, wearing the account's name.
  b.provider.awareness.setLocalStateField("cursor", { anchor: 3, head: 3 });
  await until(() => [...a.provider.awareness.getStates().values()].some((s) => s.cursor && s.user?.name === "Ada"));

  // The laptop's server link drops; both keep typing; it comes back and everything merges.
  const lost = editor(laptop.url, page.id);
  await lost.synced;
  laptop.child.kill("SIGSTOP");
  type(a.doc, " Mac while apart.", 2);
  await Bun.sleep(300);
  laptop.child.kill("SIGCONT");
  type(lost.doc, " Laptop after the pause.", 2);
  await until(() => a.text() === lost.text() && a.text().includes("Mac while apart.") && a.text().includes("Laptop after the pause."));

  // Every copy of the page's markdown catches up: each app's library and the server's.
  const final = a.text();
  await until(async () => (await call(mac.url, "/api/pages/" + page.id)).markdown === final);
  await until(async () => (await call(laptop.url, "/api/pages/" + page.id)).markdown === final);

  // An MCP-style markdown edit on one app reaches the open editor on the other without resetting it.
  const current = await call(laptop.url, "/api/pages/" + page.id);
  await call(laptop.url, "/api/pages/" + page.id, { markdown: current.markdown + "\n\n- passport", revision: current.revision }, "PATCH");
  await until(() => a.text().endsWith("- passport"));
}, 60_000);

test("a page edited offline on two apps merges once both reconnect", async () => {
  const server = await start(["sync-server/index.ts"], { HOST: "127.0.0.1", PORT: "0", SYNC_DATABASE: join(dir, "sync2.sqlite") });
  const [one, two] = await Promise.all([app("one"), app("two")]);
  const login = { remote: server.url, email: "grace@example.test", password: "temporary-login-123" };
  await call(one.url, "/api/device-sync/connect", { ...login, register: true });
  await call(two.url, "/api/device-sync/connect", { ...login, register: false });
  const page = await call(one.url, "/api/pages", { title: "Notes", markdown: "Shared line" });
  await call(one.url, "/api/device-sync/sync", {});
  await call(two.url, "/api/device-sync/sync", {});
  const a = editor(one.url, page.id), b = editor(two.url, page.id);
  await Promise.all([a.synced, b.synced]);
  a.provider.destroy();
  b.provider.destroy();

  server.child.kill("SIGSTOP"); // the server is unreachable: each app edits on its own
  const a2 = editor(one.url, page.id), b2 = editor(two.url, page.id);
  await Promise.all([a2.synced, b2.synced]);
  type(a2.doc, " + one", 0);
  type(b2.doc, "From two", 1);
  await Bun.sleep(200);
  a2.provider.destroy();
  b2.provider.destroy();
  server.child.kill("SIGCONT");

  // Nobody has the page open now: the background sync after each exchange carries the documents.
  for (let i = 0; i < 3; i++) {
    await call(one.url, "/api/device-sync/sync", {});
    await call(two.url, "/api/device-sync/sync", {});
  }
  const expected = "Shared line + one\n\nFrom two";
  await until(async () => (await call(one.url, "/api/pages/" + page.id)).markdown === expected && (await call(two.url, "/api/pages/" + page.id)).markdown === expected);
}, 60_000);

/** A sync server that can be stopped outright and started again on the same address and data. */
async function restartable(file: string) {
  const first = await start(["sync-server/index.ts"], { HOST: "127.0.0.1", PORT: "0", SYNC_DATABASE: join(dir, file) });
  const port = new URL(first.url).port;
  let current = first.child;
  return {
    url: first.url,
    async stop() {
      current.kill("SIGKILL");
      await current.exited;
    },
    async start() {
      current = (await start(["sync-server/index.ts"], { HOST: "127.0.0.1", PORT: port, SYNC_DATABASE: join(dir, file) })).child;
    },
  };
}

test("live editing carries on through the sync server going away and coming back", async () => {
  const server = await restartable("sync3.sqlite");
  const [one, two] = await Promise.all([app("drop-one"), app("drop-two")]);
  const login = { remote: server.url, email: "lin@example.test", password: "temporary-login-123" };
  await call(one.url, "/api/device-sync/connect", { ...login, register: true });
  await call(two.url, "/api/device-sync/connect", { ...login, register: false });
  const page = await call(one.url, "/api/pages", { title: "Draft", markdown: "Start" });
  await call(one.url, "/api/device-sync/sync", {});
  await call(two.url, "/api/device-sync/sync", {});
  const a = editor(one.url, page.id), b = editor(two.url, page.id);
  await Promise.all([a.synced, b.synced]);
  type(a.doc, " live", 0);
  await until(() => b.text() === "Start live");

  await server.stop(); // connections drop for real
  type(a.doc, " / one offline", 0);
  type(b.doc, "Two offline", 1);
  await Bun.sleep(500);
  expect(a.text()).not.toContain("Two offline");
  await server.start(); // the apps reconnect on their own, and the open editors merge
  await until(() => a.text() === b.text() && a.text().includes("one offline") && a.text().includes("Two offline"), 40_000);
  type(b.doc, " and back", 1);
  await until(() => a.text().endsWith("Two offline and back"));
}, 90_000);

test("pages nobody has open sync in the background, and two first copies made apart merge by text", async () => {
  const server = await restartable("sync4.sqlite");
  const [one, two] = await Promise.all([app("bg-one"), app("bg-two")]);
  const login = { remote: server.url, email: "kai@example.test", password: "temporary-login-123" };
  await call(one.url, "/api/device-sync/connect", { ...login, register: true });
  await call(two.url, "/api/device-sync/connect", { ...login, register: false });
  const page = await call(one.url, "/api/pages", { title: "List", markdown: "Milk" });
  await call(one.url, "/api/device-sync/sync", {});
  await call(two.url, "/api/device-sync/sync", {});
  expect((await call(two.url, "/api/pages/" + page.id)).markdown).toBe("Milk");

  await server.stop();
  // Neither app has a document for this page yet. Each makes one while apart, from different text: two's page was
  // edited as text (as an MCP tool would) before anyone opened it there.
  const before = await call(two.url, "/api/pages/" + page.id);
  await call(two.url, "/api/pages/" + page.id, { markdown: "Milk\n\nEggs", revision: before.revision }, "PATCH");
  const a = editor(one.url, page.id), b = editor(two.url, page.id);
  await Promise.all([a.synced, b.synced]);
  type(a.doc, " and bread", 0);
  type(b.doc, "Coffee", 2);
  await Bun.sleep(200);
  a.provider.destroy();
  b.provider.destroy();
  await Bun.sleep(1000); // both rooms unload: what's left is on disk

  await server.start();
  for (let i = 0; i < 3; i++) {
    await call(one.url, "/api/device-sync/sync", {}).catch(() => {});
    await call(two.url, "/api/device-sync/sync", {}).catch(() => {});
  }
  const expected = "Milk and bread\n\nEggs\n\nCoffee";
  await until(async () => {
    await call(one.url, "/api/device-sync/sync", {}).catch(() => {});
    await call(two.url, "/api/device-sync/sync", {}).catch(() => {});
    const [x, y] = [(await call(one.url, "/api/pages/" + page.id)).markdown, (await call(two.url, "/api/pages/" + page.id)).markdown];
    return x === expected && y === expected;
  }, 40_000);
  // And a fresh editor opens on the merged page with nothing doubled.
  const c = editor(one.url, page.id);
  await c.synced;
  expect(c.text()).toBe(expected);
}, 90_000);

test("an older sync server that asks for a sign-in on /v1/server still connects the old way", async () => {
  const old = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ error: "Sign in" }, { status: 401 }) });
  try {
    const [desk] = await Promise.all([app("probe")]);
    const info = await call(desk.url, "/api/device-sync/probe", { remote: `http://127.0.0.1:${old.port}` });
    expect(info.protocol).toBe(1);
  } finally {
    old.stop(true);
  }
}, 30_000);

test("opening a page on an app whose copy of its text is behind takes the newer text, and doesn't undo it", async () => {
  const server = await start(["sync-server/index.ts"], { HOST: "127.0.0.1", PORT: "0", SYNC_DATABASE: join(dir, "sync5.sqlite") });
  const [one, two] = await Promise.all([app("stale-one"), app("stale-two")]);
  const login = { remote: server.url, email: "sam@example.test", password: "temporary-login-123" };
  await call(one.url, "/api/device-sync/connect", { ...login, register: true });
  await call(two.url, "/api/device-sync/connect", { ...login, register: false });
  const page = await call(one.url, "/api/pages", { title: "Agenda", markdown: "Item one" });
  await call(one.url, "/api/device-sync/sync", {});
  await call(two.url, "/api/device-sync/sync", {});
  const a = editor(one.url, page.id);
  await a.synced;
  type(a.doc, ", then item two", 0);
  await Bun.sleep(300);
  // Two has not exchanged since, so its page still reads "Item one" when it opens the page live.
  const b = editor(two.url, page.id);
  await b.synced;
  await until(() => b.text() === "Item one, then item two");
  await Bun.sleep(1500);
  expect(a.text()).toBe("Item one, then item two");
  await until(async () => (await call(two.url, "/api/pages/" + page.id)).markdown === "Item one, then item two");
}, 60_000);

test("signing in to the same server at another address keeps edits made while signed out, and the server's", async () => {
  const server = await start(["sync-server/index.ts"], { HOST: "127.0.0.1", PORT: "0", SYNC_DATABASE: join(dir, "sync6.sqlite") });
  const [one, two] = await Promise.all([app("addr-one"), app("addr-two")]);
  const login = { remote: server.url, email: "rui@example.test", password: "temporary-login-123" };
  await call(one.url, "/api/device-sync/connect", { ...login, register: true });
  await call(two.url, "/api/device-sync/connect", { ...login, register: false });
  const page = await call(one.url, "/api/pages", { title: "Moves", markdown: "Start" });
  await call(one.url, "/api/device-sync/sync", {});
  await call(two.url, "/api/device-sync/sync", {});
  const a = editor(one.url, page.id);
  await a.synced;
  type(a.doc, " here", 0);
  await Bun.sleep(300);
  a.provider.destroy();

  await call(one.url, "/api/device-sync/disconnect", {});
  const b = editor(two.url, page.id); // the server's copy moves on meanwhile
  await b.synced;
  type(b.doc, "From two", 1);
  const offline = editor(one.url, page.id); // and so does one's, signed out
  await offline.synced;
  type(offline.doc, " and there", 0);
  await Bun.sleep(1000);
  offline.provider.destroy();

  await call(one.url, "/api/device-sync/connect", { ...login, remote: server.url.replace("127.0.0.1", "localhost"), register: false });
  const expected = "Start here and there\n\nFrom two";
  await until(async () => {
    await call(one.url, "/api/device-sync/sync", {}).catch(() => {});
    return (await call(one.url, "/api/pages/" + page.id)).markdown === expected && b.text() === expected;
  }, 40_000);
}, 90_000);

test("a page's documents name posts as every device does, and each app's pages as that app does", async () => {
  const server = await start(["sync-server/index.ts"], { HOST: "127.0.0.1", PORT: "0", SYNC_DATABASE: join(dir, "sync7.sqlite") });
  const [one, two] = await Promise.all([app("names-one"), app("names-two")]);
  const form = new FormData();
  form.set("file", new File(["hello"], "note.txt", { type: "text/plain" }));
  const post = (await (await fetch(one.url + "/api/files", { method: "POST", headers: { origin: one.url }, body: form })).json())[0].id as string;
  const wire = `bookmark:["files","${post.split(":")[1]}"]`;
  const page = await call(one.url, "/api/pages", { title: "Clips", markdown: `![[bookmark:${post}|compact]]\n\nNotes` });
  // A document from before signing in, as one that is open all along.
  const a = editor(one.url, page.id);
  await a.synced;
  const login = { remote: server.url, email: "kim@example.test", password: "temporary-login-123" };
  await call(one.url, "/api/device-sync/connect", { ...login, register: true });
  await call(two.url, "/api/device-sync/connect", { ...login, register: false });
  await until(async () => {
    for (const { url } of [one, two]) await call(url, "/api/device-sync/sync", {});
    return (await fetch(two.url + "/api/pages/" + page.id)).ok;
  });
  const b = editor(two.url, page.id);
  await b.synced;
  const inDocument = `[[bookmark:${wire.replaceAll("]", "%5D")}`;
  await until(() => b.text() === `!${inDocument}|compact]]\n\nNotes`);

  // Resized on one, mentioned again under this app's name on the other: nothing is doubled or left in the wrong form.
  const markdown = (size: string) => `![[bookmark:${post}|${size}]]\n\nNotes, see [[bookmark:${post}]]`;
  await call(two.url, "/api/pages/" + page.id, { markdown: markdown("624"), revision: (await call(two.url, "/api/pages/" + page.id)).revision }, "PATCH");
  await until(() => b.text() === `!${inDocument}|624]]\n\nNotes, see ${inDocument}]]`);
  for (const { url } of [one, two]) await until(async () => (await call(url, "/api/pages/" + page.id)).markdown === markdown("624"));
  expect((await call(one.url, "/api/bookmarks/" + encodeURIComponent(wire))).id).toBe(post);
}, 60_000);

test("a server upgraded to live pages after this app signed in goes live at the next start, without doubling what both have", async () => {
  const server = await start(["sync-server/index.ts"], { HOST: "127.0.0.1", PORT: "0", SYNC_DATABASE: join(dir, "sync8.sqlite") });
  let old = true;
  const proxy = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    fetch(req) {
      const { pathname, search } = new URL(req.url);
      return old && pathname === "/v1/server" ? new Response(null, { status: 401 }) : fetch(server.url + pathname + search, { method: req.method, headers: req.headers, body: req.body });
    },
  });
  try {
    const before = await app("upgraded");
    const page = await call(before.url, "/api/pages", { title: "Plan", markdown: "One" });
    const a = editor(before.url, page.id); // its document begins from "One"
    await a.synced;
    const login = { email: "lee@example.test", password: "temporary-login-123" };
    await call(before.url, "/api/device-sync/connect", { ...login, remote: `http://127.0.0.1:${proxy.port}`, register: true });
    expect((await call(before.url, "/api/device-sync")).server.live).toBe(false);
    type(a.doc, " two");
    await until(async () => (await call(before.url, "/api/pages/" + page.id)).markdown === "One two");
    const { token } = await call(server.url, "/v1/login", login);
    const there = async (init?: RequestInit) => (await fetch(server.url + "/api/pages/" + page.id, { ...init, headers: { authorization: "Bearer " + token, "content-type": "application/json" } })).json();
    await until(async () => {
      await call(before.url, "/api/device-sync/sync", {});
      return (await there()).markdown === "One two";
    });
    before.child.kill();
    await before.child.exited;

    old = false;
    await there({ method: "PATCH", body: JSON.stringify({ markdown: "One two\n\nThree", revision: (await there()).revision }) });
    const after = await app("upgraded");
    await until(async () => (await call(after.url, "/api/device-sync")).server.live);
    const text = async () => (await call(after.url, "/api/pages/" + page.id)).markdown;
    await until(async () => (await text()) !== "One two");
    await Bun.sleep(500);
    expect(await text()).toBe("One two\n\nThree");
    expect((await there()).markdown).toBe("One two\n\nThree");
  } finally {
    proxy.stop(true);
  }
}, 60_000);
