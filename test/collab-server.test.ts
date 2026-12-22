import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebsocketProvider } from "y-websocket";
import * as Y from "yjs";
import { docMarkdown, seedId, seedUpdate, setDocMarkdown } from "../src/collab/markdown";
import { toBase64 } from "../src/collab/store";
import { editText, textDocument } from "../sync-server/text";
import { createSyncServer, type SyncServer } from "../sync-server/server";

let dir: string;
let sync: SyncServer;
const providers: WebsocketProvider[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "bookmarkio-collab-"));
  sync = await createSyncServer({ database: join(dir, "sync.sqlite"), port: 0, registration: "invite", embedded: true });
});
afterAll(async () => {
  for (const p of providers) p.destroy();
  await sync.stop();
  rmSync(dir, { recursive: true, force: true });
});

const post = async (path: string, body: unknown, token?: string, method = "POST") => {
  const res = await fetch(sync.url + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};
const get = async (path: string, token: string) => {
  const res = await fetch(sync.url + path, { headers: { authorization: "Bearer " + token } });
  return { status: res.status, body: await res.json() };
};
const stamp = (n: number, device = "11111111-1111-4111-8111-111111111111") => String(n).padStart(16, "0") + "-" + device;
let clock = Date.now();
/** A page, created as an app would: its fields through the change log. */
async function makePage(token: string, id: string, title = "Plan") {
  const s = stamp(++clock);
  const now = new Date().toISOString();
  const changes = Object.entries({ $alive: true, title, createdAt: now, updatedAt: now, position: 1 }).map(([field, value]) => ({ entity: "page", id, field, value, stamp: s }));
  expect((await post("/v1/exchange", { cursor: 0, changes }, token)).status).toBe(200);
}
/** A y-websocket client, as the editor and the iOS app connect. */
function client(token: string, room: string, name = "client", params: Record<string, string> = {}) {
  const doc = new Y.Doc();
  const headers = { authorization: "Bearer " + token };
  class Socket extends WebSocket {
    constructor(url: string | URL) {
      super(url, { headers } as unknown as string[]);
    }
  }
  const provider = new WebsocketProvider(sync.url.replace("http", "ws") + "/v1/collab", room, doc, { WebSocketPolyfill: Socket as typeof WebSocket, disableBc: true, params });
  provider.awareness.setLocalStateField("user", { id: "spoof", name: "Not " + name, color: "#000000" });
  providers.push(provider);
  return { doc, provider, text: () => docMarkdown(doc) };
}
const synced = (p: WebsocketProvider) => new Promise<void>((done) => (p.synced ? done() : p.once("sync", (s: boolean) => s && done())));
async function until(check: () => boolean | Promise<boolean>, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error("Timed out");
    await Bun.sleep(20);
  }
}
const paragraph = (doc: Y.Doc, text: string, at = doc.getXmlFragment("default").length) => {
  const p = new Y.XmlElement("paragraph");
  p.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment("default").insert(at, [p]);
};
function typeInto(doc: Y.Doc, index: number, offset: number, text: string) {
  const block = doc.getXmlFragment("default").get(index) as Y.XmlElement;
  if (!block.length) block.insert(0, [new Y.XmlText()]);
  (block.get(0) as Y.XmlText).insert(offset, text);
}

let ada: { token: string; user: { id: string; role: string; name: string; color: string } };
let grace: { token: string; user: { id: string; role: string } };

describe("accounts", () => {
  test("the first account sets the server up as its admin", async () => {
    expect((await get("/v1/server", "")).body).toMatchObject({ firstRun: true, registration: "open", protocol: 2 });
    const res = await post("/v1/register", { email: "ada@example.com", password: "correct horse battery", name: "Ada Lovelace", device: "Ada's Mac" });
    expect(res.status).toBe(200);
    ada = res.body;
    expect(ada.user).toMatchObject({ name: "Ada Lovelace", role: "admin" });
    expect(ada.user.color).toMatch(/^#[0-9a-f]{6}$/);
    expect((await get("/v1/server", "")).body).toMatchObject({ firstRun: false, registration: "invite" });
  });

  test("after that, an account needs an invite the admin made", async () => {
    expect((await post("/v1/register", { email: "grace@example.com", password: "correct horse battery" })).status).toBe(403);
    const invite = await post("/v1/admin/invites", { maxUses: 1 }, ada.token);
    expect(invite.body.code).toMatch(/^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
    const res = await post("/v1/register", { email: "grace@example.com", password: "correct horse battery", invite: invite.body.code.toLowerCase(), device: "Grace's iPhone" });
    expect(res.status).toBe(200);
    grace = res.body;
    expect(grace.user.role).toBe("member");
    // used up
    expect((await post("/v1/register", { email: "x@example.com", password: "correct horse battery", invite: invite.body.code })).status).toBe(403);
    expect((await post("/v1/admin/invites", {}, grace.token)).status).toBe(403);

    // The web app's sign-up takes an invite too.
    const web = (body: unknown) => fetch(sync.url + "/web/register", { method: "POST", headers: { "content-type": "application/json", origin: sync.url }, body: JSON.stringify(body) });
    expect((await web({ email: "web@example.com", password: "correct horse battery" })).status).toBe(403);
    const second = await post("/v1/admin/invites", { maxUses: 1 }, ada.token);
    const joined = await web({ email: "web@example.com", password: "correct horse battery", invite: second.body.code });
    expect(joined.status).toBe(200);
    expect(joined.headers.get("set-cookie")).toBeTruthy();
  });

  test("profiles, devices and the people list", async () => {
    expect((await post("/v1/me", { name: "Grace Hopper", color: "#0891B2" }, grace.token, "PATCH")).body).toMatchObject({ name: "Grace Hopper", color: "#0891b2" });
    const devices = await get("/v1/devices", grace.token);
    expect(devices.body).toEqual([expect.objectContaining({ name: "Grace's iPhone", current: true })]);
    const people = await get("/v1/admin/users", ada.token);
    expect(people.body.map((u: { name: string }) => u.name).sort()).toEqual(["Ada Lovelace", "Grace Hopper", "Web"]); // the web sign-up has no name yet: it shows the start of its email
  });

  test("an admin can close registration", async () => {
    expect((await post("/v1/admin/settings", { registration: "closed", name: "Ada's Mac" }, ada.token, "PATCH")).body).toMatchObject({ registration: "closed", name: "Ada's Mac" });
    expect((await get("/v1/server", "")).body).toMatchObject({ name: "Ada's Mac", registration: "closed" });
    expect((await post("/v1/register", { email: "y@example.com", password: "correct horse battery" })).status).toBe(403);
  });
});

describe("live documents", () => {
  test("two devices editing one page at once converge, and the page's markdown follows", async () => {
    await makePage(ada.token, "page-1");
    const a = client(ada.token, "page-1", "mac"), b = client(ada.token, "page-1", "phone");
    await Promise.all([synced(a.provider), synced(b.provider)]);
    // A new page's document starts as one empty paragraph, the same on every device.
    expect(a.doc.getXmlFragment("default").length).toBe(1);
    typeInto(a.doc, 0, 0, "Hello");
    typeInto(b.doc, 0, 0, "World");
    paragraph(a.doc, "from the mac");
    paragraph(b.doc, "from the phone");
    await until(() => a.text() === b.text() && a.text().includes("from the phone") && a.text().includes("from the mac"));
    expect(a.text()).toMatch(/^(HelloWorld|WorldHello)/);
    // The change log carries the text for search, excerpts and older apps.
    await until(async () => (await get("/api/pages/page-1", ada.token)).body.markdown === a.text());
  });

  test("presence carries the signed-in name and colour, not what the client claims", async () => {
    const a = client(ada.token, "page-1", "mac");
    const g = client(grace.token, `${ada.user.id}/page-1`, "grace");
    await synced(a.provider);
    // Grace is not a member yet: her socket is refused.
    await Bun.sleep(300);
    expect(g.provider.synced).toBe(false);
    g.provider.destroy();
    const b = client(ada.token, "page-1", "other");
    b.provider.awareness.setLocalStateField("cursor", { anchor: 1, head: 1 });
    await until(() => [...a.provider.awareness.getStates().values()].some((s) => s.cursor));
    const theirs = [...a.provider.awareness.getStates().entries()].find(([id]) => id === b.doc.clientID)![1];
    expect(theirs.user).toEqual({ id: ada.user.id, name: "Ada Lovelace", color: ada.user.color });
    // A new name shows on open pages from the next presence update, without reconnecting.
    await post("/v1/me", { name: "Ada K." }, ada.token, "PATCH");
    b.provider.awareness.setLocalStateField("cursor", { anchor: 2, head: 2 });
    await until(() => a.provider.awareness.getStates().get(b.doc.clientID)?.user?.name === "Ada K.");
    await post("/v1/me", { name: "Ada Lovelace" }, ada.token, "PATCH");
    b.provider.destroy();
    await until(() => !a.provider.awareness.getStates().has(b.doc.clientID));
  });

  test("a member edits the owner's page live; a viewer watches but cannot write", async () => {
    expect((await post("/v1/page-access/me/page-1/invite", { emails: ["grace@example.com"], role: "edit" }, ada.token)).status).toBe(200);
    const a = client(ada.token, "page-1", "ada");
    const g = client(grace.token, encodeURIComponent(`${ada.user.id}/page-1`), "grace"); // as the editor names it
    await Promise.all([synced(a.provider), synced(g.provider)]);
    paragraph(g.doc, "Grace was here");
    await until(() => a.text().includes("Grace was here"));
    const graceInAda = () => [...a.provider.awareness.getStates().values()].find((s) => s.user?.id === grace.user.id);
    g.provider.awareness.setLocalStateField("typing", Date.now());
    await until(() => !!graceInAda());
    expect(graceInAda()!.user.name).toBe("Grace Hopper");
    expect((await get("/v1/shared-pages", grace.token)).body).toEqual([expect.objectContaining({ ownerId: Number(ada.user.id), role: "edit", page: expect.objectContaining({ id: "page-1", title: "Plan" }) })]);
    expect((await get("/api/device-sync/shared-pages", grace.token)).body).toEqual((await get("/v1/shared-pages", grace.token)).body); // the web app's path

    // Down to view: her socket reconnects read-only and her edits go nowhere.
    await post("/v1/page-access/me/page-1/members", { email: "grace@example.com", role: "view" }, ada.token, "PATCH");
    g.provider.disconnect();
    g.provider.connect();
    await synced(g.provider);
    paragraph(g.doc, "should not land");
    paragraph(a.doc, "owner still writes");
    await until(() => g.text().includes("owner still writes"));
    await Bun.sleep(200);
    expect(a.text()).not.toContain("should not land");

    // Removed: the open socket closes.
    expect((await post("/v1/page-access/me/page-1/members", { email: "grace@example.com", role: "remove" }, ada.token, "PATCH")).status).toBe(200);
    await until(() => !g.provider.wsconnected);
  });

  test("a device that edits while offline merges when it reconnects", async () => {
    await makePage(ada.token, "page-2");
    const a = client(ada.token, "page-2", "mac"), b = client(ada.token, "page-2", "phone");
    await Promise.all([synced(a.provider), synced(b.provider)]);
    typeInto(a.doc, 0, 0, "Shared start.");
    await until(() => b.text() === "Shared start.");
    b.provider.disconnect();
    typeInto(b.doc, 0, 13, " Phone offline edit.");
    paragraph(b.doc, "Phone paragraph");
    typeInto(a.doc, 0, 0, "Mac edit. ");
    paragraph(a.doc, "Mac paragraph");
    await Bun.sleep(100);
    expect(a.text()).not.toContain("Phone");
    b.provider.connect();
    await until(() => a.text() === b.text() && a.text().includes("Phone paragraph"));
    expect(a.text().split("\n\n")[0]).toBe("Mac edit. Shared start. Phone offline edit.");
  });

  test("twenty people typing at once all converge", async () => {
    await makePage(ada.token, "page-3");
    const many = Array.from({ length: 20 }, (_, i) => client(ada.token, "page-3", "c" + i));
    await Promise.all(many.map((c) => synced(c.provider)));
    for (let round = 0; round < 5; round++) {
      many.forEach((c, i) => typeInto(c.doc, 0, 0, `${i}:${round} `));
      await Bun.sleep(5);
    }
    await until(() => new Set(many.map((c) => c.text())).size === 1, 10_000);
    for (let i = 0; i < 20; i++) for (let r = 0; r < 5; r++) expect(many[0]!.text()).toContain(`${i}:${r} `);
    for (const c of many) c.provider.destroy();
  });

  test("a large page (2 MB, 10,000 paragraphs) loads and syncs quickly", async () => {
    await makePage(ada.token, "page-4");
    const a = client(ada.token, "page-4");
    await synced(a.provider);
    const line = "x".repeat(200);
    a.doc.transact(() => {
      for (let i = 0; i < 10_000; i++) paragraph(a.doc, `${i} ${line}`);
    });
    const started = performance.now();
    const b = client(ada.token, "page-4");
    await synced(b.provider);
    await until(() => b.doc.getXmlFragment("default").length === 10_001, 20_000);
    expect(performance.now() - started).toBeLessThan(10_000);
    typeInto(b.doc, 5000, 0, "edited ");
    await until(() => ((a.doc.getXmlFragment("default").get(5000) as Y.XmlElement).get(0) as Y.XmlText).toString().startsWith("edited "));
  }, 30_000);

  test("a document survives the server restarting", async () => {
    const open = client(ada.token, "page-2");
    await synced(open.provider);
    const before = open.text();
    expect(before).toContain("Phone paragraph");
    for (const p of providers) p.destroy();
    providers.length = 0;
    const port = Number(new URL(sync.url).port);
    await sync.stop();
    sync = await createSyncServer({ database: join(dir, "sync.sqlite"), port, embedded: true });
    const a = client(ada.token, "page-2");
    await synced(a.provider);
    expect(a.text()).toBe(before);
  });
});

describe("background sync and older apps", () => {
  test("a page an older app wrote as text becomes a document with that text", async () => {
    const device = "22222222-2222-4222-8222-222222222222";
    const text = textDocument({}, "markdown");
    const s = stamp(++clock, device);
    const now = new Date().toISOString();
    const changes = [
      ...Object.entries({ $alive: true, title: "Old", createdAt: now, updatedAt: now, position: 2 }).map(([field, value]) => ({ entity: "page", id: "old-1", field, value, stamp: s })),
      { entity: "page", id: "old-1", field: "markdown:" + device, value: editText(text, "# Notes\n\nWritten by an older app"), stamp: s },
    ];
    await post("/v1/exchange", { cursor: 0, changes }, ada.token);
    const a = client(ada.token, "old-1");
    await synced(a.provider);
    expect(a.text()).toBe("# Notes\n\nWritten by an older app");

    // The older app edits again: the live document takes the change without losing what is open.
    const s2 = stamp(++clock, device);
    await post("/v1/exchange", { cursor: 0, changes: [{ entity: "page", id: "old-1", field: "markdown:" + device, value: editText(text, "# Notes\n\nWritten by an older app, then edited"), stamp: s2 }] }, ada.token);
    await until(() => a.text() === "# Notes\n\nWritten by an older app, then edited").catch((e) => {
      throw new Error("old app edit not live: " + JSON.stringify(a.text()) + e);
    });

    // And a live edit reaches the older app as text.
    paragraph(a.doc, "From the new editor");
    await until(async () => {
      const fields: Record<string, unknown> = {};
      for (let cursor = 0, more = true; more; ) {
        const { body } = await post("/v1/exchange", { cursor, changes: [] }, ada.token);
        for (const c of body.changes) if (c.id === "old-1") fields[c.field] = c.value;
        ({ cursor, more } = body);
      }
      const doc = textDocument(fields, "markdown");
      return doc.getText("body").toString().endsWith("From the new editor");
    });
  });

  test("a page opened live before it has any text still reaches other devices, with empty text", async () => {
    await makePage(ada.token, "blank-1", "Untitled");
    const a = client(ada.token, "blank-1");
    await synced(a.provider);
    await until(async () => {
      const fields: string[] = [];
      for (let cursor = 0, more = true; more; ) {
        const { body } = await post("/v1/exchange", { cursor, changes: [] }, ada.token);
        for (const c of body.changes) if (c.id === "blank-1") fields.push(c.field);
        ({ cursor, more } = body);
      }
      return fields.some((f) => f.startsWith("markdown"));
    });
  });

  test("the web app's stream of library changes is open to a signed-in browser", async () => {
    const controller = new AbortController();
    const res = await fetch(sync.url + "/api/events", { headers: { authorization: "Bearer " + ada.token }, signal: controller.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    controller.abort();
  });

  test("a socket that names another account than its sign-in is refused", async () => {
    const wrong = client(ada.token, "page-1", "tab", { account: "grace@example.com" });
    await Bun.sleep(500);
    expect(wrong.provider.synced).toBe(false);
    wrong.provider.destroy();
    const right = client(ada.token, "page-1", "tab", { account: "ada@example.com" });
    await synced(right.provider);
    right.provider.destroy();
  });

  test("HTTP sync sends what each side lacks", async () => {
    await makePage(ada.token, "page-5");
    const local = new Y.Doc();
    Y.applyUpdate(local, seedUpdate("page-5", ""));
    setDocMarkdown(local, "Written on a plane");
    const res = await post("/v1/docs/page-5/sync", { update: toBase64(Y.encodeStateAsUpdate(local)), stateVector: toBase64(Y.encodeStateVector(local)), seed: seedId("page-5", "") }, ada.token);
    expect(res.body.conflict).toBe(false);
    expect((await post("/v1/docs/page-5/sync", {}, ada.token)).status).toBe(200);
    const a = client(ada.token, "page-5");
    await synced(a.provider);
    expect(a.text()).toBe("Written on a plane");
  });

  test("a device's own first copy that started from other text is sent back to start from the server's", async () => {
    const local = new Y.Doc();
    Y.applyUpdate(local, seedUpdate("page-5", "Something else entirely"));
    const res = await post("/v1/docs/page-5/sync", { update: toBase64(Y.encodeStateAsUpdate(local)), seed: seedId("page-5", "Something else entirely") }, ada.token);
    expect(res.body.conflict).toBe(true);
    const server = new Y.Doc();
    Y.applyUpdate(server, Buffer.from(res.body.update, "base64"));
    expect(docMarkdown(server)).toBe("Written on a plane");
  });

  test("a device's first copy of a page that has text but no document yet doesn't replace edits it never saw", async () => {
    const device = "33333333-3333-4333-8333-333333333333";
    const text = textDocument({}, "markdown");
    const write = async (id: string, markdown: string) => {
      const s = stamp(++clock, device);
      const now = new Date().toISOString();
      const fields = { $alive: true, title: "Trip", createdAt: now, updatedAt: now, position: 3, ["markdown:" + device]: editText(text, markdown) };
      await post("/v1/exchange", { cursor: 0, changes: Object.entries(fields).map(([field, value]) => ({ entity: "page", id, field, value, stamp: s })) }, ada.token);
    };
    /** A desktop's first copy, made offline from text and then edited. */
    const firstCopy = (id: string, from: string, to: string) => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, seedUpdate(id, from));
      setDocMarkdown(doc, to);
      return { update: toBase64(Y.encodeStateAsUpdate(doc)), seed: seedId(id, from) };
    };

    // Another app edited the text after the desktop made its copy: the desktop gets a conflict and merges by text.
    await write("trip", "Pack the tent");
    const behind = firstCopy("trip", "Pack the tent", "Pack the tent\n\nBuy fuel");
    await write("trip", "Pack the tent and the stove");
    const res = await post("/v1/docs/trip/sync", behind, ada.token);
    expect(res.body.conflict).toBe(true);
    const server = new Y.Doc();
    Y.applyUpdate(server, Buffer.from(res.body.update, "base64"));
    expect(docMarkdown(server)).toBe("Pack the tent and the stove");

    // A first copy made from exactly the server's text is taken as it is.
    await write("trip-2", "Water");
    const current = await post("/v1/docs/trip-2/sync", firstCopy("trip-2", "Water", "Water\n\nSnacks"), ada.token);
    expect(current.body.conflict).toBe(false);
    expect((await get("/v1/docs/trip-2/markdown", ada.token)).body.markdown).toBe("Water\n\nSnacks");
  });

  test("deleting a page lets go of everyone who has it open, by the change log or the web app", async () => {
    /** Opens room as Grace; once it is in step, gives the code its socket will first close with. */
    const open = async (room: string) => {
      const { provider } = client(grace.token, room);
      await synced(provider);
      return {
        closed: new Promise<number>((done) => provider.once("connection-close", (event: CloseEvent | null) => {
          provider.disconnect();
          done(event?.code ?? 0);
        })),
      };
    };
    for (const [id, remove] of [
      ["gone-1", (id: string) => post("/v1/exchange", { cursor: 0, changes: [{ entity: "page", id, field: "$alive", value: false, stamp: stamp(++clock) }] }, ada.token)],
      ["gone-2", (id: string) => post(`/api/pages/${id}`, {}, ada.token, "DELETE")],
    ] as const) {
      await makePage(ada.token, id);
      await post(`/v1/page-access/me/${id}/invite`, { emails: ["grace@example.com"], role: "edit" }, ada.token);
      const onGrace = await open(`${ada.user.id}/${id}`);
      expect((await remove(id)).status).toBe(200);
      expect(await onGrace.closed).toBe(4404);
      expect((await post(`/v1/docs/${ada.user.id}/${id}/sync`, {}, grace.token)).status).toBe(404);
    }
  });

  test("every way a sign-in or an account ends closes the pages it has open", async () => {
    await post("/v1/admin/settings", { registration: "invite" }, ada.token, "PATCH");
    const join = async (email: string) => {
      const invite = await post("/v1/admin/invites", {}, ada.token);
      return (await post("/v1/register", { email, password: "correct horse battery", invite: invite.body.code, device: "Phone" })).body as { token: string; user: { id: string } };
    };
    const signIn = async (email: string) => (await post("/v1/login", { email, password: "correct horse battery", device: "Laptop" })).body.token as string;
    /** Opens room as token; once it is in step, gives the code its socket will first close with. */
    async function opened(token: string, room: string) {
      const { provider } = client(token, room);
      await synced(provider);
      return {
        closed: new Promise<number>((done) => provider.once("connection-close", (event: CloseEvent | null) => {
          provider.disconnect();
          done(event?.code ?? 0);
        })),
      };
    }
    const lin = await join("lin@example.com");
    await makePage(ada.token, "page-ends");
    await post("/v1/page-access/me/page-ends/invite", { emails: ["lin@example.com"], role: "edit" }, ada.token);
    const room = `${ada.user.id}/page-ends`;

    // Signing a device out from the Devices list.
    const laptop = await signIn("lin@example.com");
    const onLaptop = await opened(laptop, room);
    const other = (await get("/v1/devices", lin.token)).body.find((d: { current: boolean }) => !d.current);
    expect((await post(`/v1/devices/${other.id}`, {}, lin.token, "DELETE")).status).toBe(204);
    expect(await onLaptop.closed).toBe(4401);
    expect((await get("/v1/devices", laptop)).status).toBe(401);

    // Signing out on the device itself.
    const tablet = await signIn("lin@example.com");
    const onTablet = await opened(tablet, room);
    expect((await post("/v1/logout", {}, tablet)).status).toBe(204);
    expect(await onTablet.closed).toBe(4401);

    // An admin removing the account: its pages close, and it leaves the pages it was a member of.
    const onPhone = await opened(lin.token, room);
    expect((await post(`/v1/admin/users/${lin.user.id}`, {}, ada.token, "DELETE")).status).toBe(204);
    expect(await onPhone.closed).toBe(4401);
    expect((await get("/v1/page-access/me/page-ends", ada.token)).body.people).toEqual([]);

    // Deleting your own account.
    const bo = await join("bo@example.com");
    await makePage(bo.token, "bo-page");
    const onOwn = await opened(bo.token, "bo-page");
    expect((await post("/v1/account", { password: "correct horse battery" }, bo.token, "DELETE")).status).toBe(204);
    expect(await onOwn.closed).toBe(4401);
    expect((await get("/v1/me", bo.token)).status).toBe(401);
  });

  test("someone without access gets nothing", async () => {
    expect((await post(`/v1/docs/${ada.user.id}/page-5/sync`, {}, grace.token)).status).toBe(404);
    expect((await post("/v1/docs/page-5/sync", {}, "x".repeat(43))).status).toBe(401);
  });
});
