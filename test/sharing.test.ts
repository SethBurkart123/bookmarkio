import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { WebsocketProvider } from "y-websocket";
import * as Y from "yjs";
import { CLOSE } from "../src/collab/close";
import { docMarkdown } from "../src/collab/markdown";
import { toBase64 } from "../src/collab/store";

// Page sharing on the sync server: who a grant or a link reaches, and that nothing reaches further.
let dir: string, file: string, base: string, proc: Bun.Subprocess;
const users: Record<string, { token: string; cookie: string; id: number }> = {};
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+javsAAAAASUVORK5CYII=", "base64");
const hash = new Bun.CryptoHasher("sha256").update(png).digest("hex");

function request(path: string, method = "GET", body?: unknown, who?: string, cookie = false) {
  const headers = new Headers({ "content-type": "application/json", origin: base });
  if (who && !cookie) headers.set("authorization", "Bearer " + users[who]!.token);
  if (who && cookie) headers.set("cookie", "bookmarkio_session=" + users[who]!.cookie);
  return fetch(base + path, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
}
async function ok(path: string, method = "GET", body?: unknown, who: string | null = "owner") {
  const res = await request(path, method, body, who ?? undefined);
  if (!res.ok) throw Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.json();
}
let counter = 0;
async function sync(who: string, entity: string, id: string, fields: Record<string, unknown>) {
  const stamp = String(Date.now() * 10 + ++counter).padStart(16, "0") + "-00000000-0000-4000-8000-000000000000";
  await ok("/v1/exchange", "POST", { cursor: 0, changes: Object.entries(fields).map(([field, value]) => ({ entity, id, field, value, stamp })) }, who);
}
const page = (id: string, title: string, parentId: string | null, markdown = "") =>
  sync("owner", "page", id, { $alive: true, title, parentId, markdown, position: 0, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" });
const access = (id: string, action = "", owner = "me") => `/v1/page-access/${owner}/${encodeURIComponent(id)}${action && "/" + action}`;
const html = async (path: string, who?: string) => {
  const res = await request(path, "GET", undefined, who, true);
  return { status: res.status, text: await res.text(), headers: res.headers };
};
/** A page's live document, as an editor opens it: with an account, or with neither account nor origin, as an app does. */
const providers: WebsocketProvider[] = [];
async function open(room: string, who?: string) {
  const headers: Record<string, string> = who ? { authorization: "Bearer " + users[who]!.token } : {};
  class Socket extends WebSocket {
    constructor(url: string | URL) { super(url, { headers } as unknown as string[]); }
  }
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(base.replace("http", "ws") + "/v1/collab", room, doc, { WebSocketPolyfill: Socket as typeof WebSocket, disableBc: true });
  providers.push(provider);
  provider.awareness.setLocalStateField("user", { id: "spoof", name: "The owner", color: "#000000" });
  const closed: number[] = [];
  provider.on("connection-close", (e: CloseEvent | null) => { closed.push(e?.code ?? 0); provider.shouldConnect = false; }); // stays closed, so a test sees why
  await until(() => provider.synced);
  const type = (text: string) => {
    const p = new Y.XmlElement("paragraph");
    p.insert(0, [new Y.XmlText(text)]);
    doc.getXmlFragment("default").push([p]);
  };
  const others = () => [...provider.awareness.getStates()].filter(([id]) => id !== doc.clientID).map(([, s]) => s.user);
  return { doc, provider, closed, type, others, text: () => docMarkdown(doc) };
}
async function until(check: () => boolean | Promise<boolean>, ms = 5000) {
  for (const end = Date.now() + ms; !(await check()); await Bun.sleep(20)) if (Date.now() > end) throw new Error("Timed out");
}
/** Whether the server refuses a socket to this page before it opens. */
const refused = (room: string) => new Promise<boolean>((done) => {
  const socket = new WebSocket(base.replace("http", "ws") + "/v1/collab/" + room);
  socket.onopen = () => (socket.close(), done(false));
  socket.onerror = () => done(true);
});

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "bookmarkio-page-sharing-"));
  file = join(dir, "server.sqlite");
  proc = Bun.spawn([process.execPath, "sync-server/index.ts"], {
    env: { ...process.env, PORT: "0", HOST: "127.0.0.1", SYNC_DATABASE: file, SYNC_REGISTRATION: "open" },
    stdout: "pipe", stderr: "inherit",
  });
  const line = await (proc.stdout as ReadableStream<Uint8Array>).getReader().read();
  base = new TextDecoder().decode(line.value).match(/http:\/\/127\.0\.0\.1:\d+/)![0];
  for (const name of ["owner", "bob", "carol"]) {
    const credentials = { email: name + "@example.test", password: "a long enough password" };
    const { token } = await ok("/v1/register", "POST", credentials, null);
    const web = await fetch(base + "/web/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify(credentials) });
    const cookie = web.headers.get("set-cookie")!.match(/bookmarkio_session=([\w-]+)/)![1]!;
    users[name] = { token, cookie, id: 0 };
  }
  const db = new Database(file, { readonly: true });
  for (const name of Object.keys(users)) users[name]!.id = db.query<{ id: number }, [string]>("SELECT id FROM users WHERE email=?").get(name + "@example.test")!.id;
  db.close();

  // root ─┬─ child ── grandchild
  //       ├─ secret (private)
  //       └─ folder
  // other (top level, never shared)
  await page("other", "Other <b>secret</b> plans", null, "Nobody should read this.");
  await page("root", "Trip plans", null, "Start here. See [[page:child]] and [[page:other]] and [[page:secret]].\n\n![[bookmark:pic]]");
  await page("child", "Day one", "root", "Morning walk.\n\n![[bookmark:pic]]");
  await page("grandchild", "Lunch spots", "child", "Noodles.");
  await page("secret", "Diary", "root", "Private words.");
  await sync("owner", "page", "secret", { private: true });
  const upload = await fetch(base + "/v1/blobs/" + hash, { method: "PUT", body: png, headers: { authorization: "Bearer " + users.owner!.token } });
  expect(upload.ok).toBe(true);
  await sync("owner", "bookmark", "pic", { $alive: true, title: "A photo", plugin: "web", url: "https://example.org/photo", attachments: [{ type: "image", sha256: hash }] });
});
afterAll(async () => {
  for (const p of providers) p.destroy();
  proc?.kill();
  await proc?.exited;
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("people", () => {
  test("an invite reaches the page and the pages under it, and nothing above or beside", async () => {
    const panel = await ok(access("child", "invite"), "POST", { emails: ["Bob@Example.test"], role: "view" });
    expect(panel.people).toEqual([expect.objectContaining({ email: "bob@example.test", role: "view", pending: false })]);
    const shared = await ok("/v1/shared-pages", "GET", undefined, "bob");
    expect(shared.map((s: { page: { id: string } }) => s.page.id)).toEqual(["child"]);
    expect((await ok(access("child", "", String(users.owner!.id)), "GET", undefined, "bob")).you.role).toBe("view");
    expect((await ok(access("grandchild", "", String(users.owner!.id)), "GET", undefined, "bob")).people[0].inheritedFrom.id).toBe("child");
    expect((await request(access("root", "", String(users.owner!.id)), "GET", undefined, "bob")).status).toBe(404);
    expect((await request(access("other", "", String(users.owner!.id)), "GET", undefined, "bob")).status).toBe(404);
    expect((await request(access("child", "", String(users.owner!.id)), "GET", undefined, "carol")).status).toBe(404);
    // "me" is always the caller's own library.
    expect((await request(access("child"), "GET", undefined, "bob")).status).toBe(404);
  });

  test("a viewer can't change sharing or give access", async () => {
    const at = (a: string) => access("child", a, String(users.owner!.id));
    expect((await request(at("general"), "PATCH", { audience: "link" }, "bob")).status).toBe(403);
    expect((await request(at("invite"), "POST", { emails: ["carol@example.test"], role: "view" }, "bob")).status).toBe(403);
    expect((await request(at("members"), "PATCH", { email: "bob@example.test", role: "full" }, "bob")).status).toBe(403);
  });

  test("an invited reader opens the page in a browser, with only their pages linked", async () => {
    const { status, text } = await html(`/page/${users.owner!.id}/child`, "bob");
    expect(status).toBe(200);
    expect(text).toContain("Day one");
    expect(text).toContain("Lunch spots"); // the page inside
    expect(text).not.toContain("Trip plans"); // the parent isn't theirs
    expect((await html(`/page/${users.owner!.id}/root`, "bob")).status).toBe(404);
    expect((await html(`/page/${users.owner!.id}/child`, "carol")).status).toBe(404);
    expect((await html(`/page/${users.owner!.id}/child`)).status).toBe(401);
    expect((await request(`/page/${users.owner!.id}/child/blob/${hash}`, "GET", undefined, "bob", true)).status).toBe(200);
    expect((await request(`/page/${users.owner!.id}/grandchild/blob/${hash}`, "GET", undefined, "bob", true)).status).toBe(404); // not on that page
  });

  test("removing someone on a subpage blocks the inherited invite there only", async () => {
    await ok(access("grandchild", "members"), "PATCH", { email: "bob@example.test", role: "remove" });
    expect((await html(`/page/${users.owner!.id}/grandchild`, "bob")).status).toBe(404);
    expect((await html(`/page/${users.owner!.id}/child`, "bob")).text).not.toContain("Lunch spots");
    await ok(access("grandchild", "members"), "PATCH", { email: "bob@example.test", role: "inherit" });
    expect((await html(`/page/${users.owner!.id}/grandchild`, "bob")).status).toBe(200);
  });

  test("an editor can share only when allowed, and never above their own role", async () => {
    await ok(access("child", "members"), "PATCH", { email: "bob@example.test", role: "edit" });
    const at = (a: string) => access("child", a, String(users.owner!.id));
    expect((await request(at("invite"), "POST", { emails: ["carol@example.test"], role: "view" }, "bob")).status).toBe(403);
    await ok(access("child", "settings"), "PATCH", { editorsCanShare: true });
    expect((await request(at("invite"), "POST", { emails: ["carol@example.test"], role: "full" }, "bob")).status).toBe(403);
    expect((await request(at("invite"), "POST", { emails: ["carol@example.test"], role: "edit" }, "bob")).ok).toBe(true);
    expect((await ok(at(""), "GET", undefined, "carol")).you.role).toBe("edit");
    expect((await request(at("general"), "PATCH", { audience: "link" }, "bob")).status).toBe(403);
    await ok(access("child", "settings"), "PATCH", { editorsCanShare: false });
    await ok(access("child", "members"), "PATCH", { email: "carol@example.test", role: "remove" });
    await ok(access("child", "members"), "PATCH", { email: "bob@example.test", role: "view" });
  });

  test("a page shared on its own below one someone was removed from stays reachable, and the page between stays hidden", async () => {
    await ok(access("root", "invite"), "POST", { emails: ["carol@example.test"], role: "view" });
    await ok(access("child", "members"), "PATCH", { email: "carol@example.test", role: "remove" });
    await ok(access("grandchild", "invite"), "POST", { emails: ["carol@example.test"], role: "view" });
    const shared = (await ok("/v1/shared-pages", "GET", undefined, "carol")).map((s: { page: { id: string } }) => s.page.id);
    expect(shared).toContain("root");
    expect(shared).toContain("grandchild");
    const page = await html(`/page/${users.owner!.id}/grandchild`, "carol");
    expect(page.status).toBe(200);
    expect(page.text).not.toContain("Day one");
    expect(page.text).not.toContain("Trip plans");
    for (const [id, role] of [["root", "remove"], ["child", "inherit"], ["grandchild", "remove"]])
      await ok(access(id!, "members"), "PATCH", { email: "carol@example.test", role });
  });

  test("the server says which roles someone may give, and an invitee can leave", async () => {
    expect((await ok(access("child"))).grantable).toEqual(["full", "edit", "view"]);
    await ok(access("child", "members"), "PATCH", { email: "carol@example.test", role: "edit" });
    const theirs = access("child", "", String(users.owner!.id));
    expect((await ok(theirs, "GET", undefined, "carol")).grantable).toEqual([]); // editors share only when the page allows it
    await ok(access("child", "settings"), "PATCH", { editorsCanShare: true });
    expect((await ok(theirs, "GET", undefined, "carol")).grantable).toEqual(["edit", "view"]);
    await ok(access("child", "settings"), "PATCH", { editorsCanShare: null });
    expect((await request(access("child", "leave", String(users.owner!.id)), "POST", {}, "carol")).status).toBe(204);
    expect((await request(theirs, "GET", undefined, "carol")).status).toBe(404);
    expect((await request(access("child", "leave"), "POST", {}, "owner")).status).toBe(404); // the owner can't leave their own page
    expect((await request("/v1/pages/child/members", "POST", { email: "carol@example.test", role: "edit" }, "owner")).status).toBe(404); // the old route is gone
    expect((await request("/v1/shared", "GET", undefined, "carol")).status).toBe(404);
  });

  test("private pages and their subpages can't be shared, even to the owner's own invites", async () => {
    expect((await request(access("secret", "invite"), "POST", { emails: ["bob@example.test"], role: "view" }, "owner")).status).toBe(409);
    expect((await request(access("secret", "general"), "PATCH", { audience: "link" }, "owner")).status).toBe(409);
    expect((await ok(access("secret"))).page.private).toBe(true);
  });

  test("bad input is refused", async () => {
    expect((await request(access("child", "invite"), "POST", { emails: ["not an email"], role: "view" }, "owner")).status).toBe(400);
    expect((await request(access("child", "invite"), "POST", { emails: ["x@example.test"], role: "owner" }, "owner")).status).toBe(400);
    expect((await request(access("child", "general"), "PATCH", { role: "full" }, "owner")).status).toBe(400);
    expect((await request(access("child", "general"), "PATCH", { expires: "1y" }, "owner")).status).toBe(400);
    expect((await request(access("missing"), "GET", undefined, "owner")).status).toBe(404);
    expect((await request(access("child"), "GET")).status).toBe(401);
  });

  test("someone invited before they have an account shows as pending, and gets access on sign-up", async () => {
    const panel = await ok(access("grandchild", "invite"), "POST", { emails: ["dana@example.test"], role: "view" });
    expect(panel.people.find((p: { email: string }) => p.email === "dana@example.test").pending).toBe(true);
    const { token } = await ok("/v1/register", "POST", { email: "dana@example.test", password: "a long enough password" }, null);
    users.dana = { token, cookie: "", id: 0 };
    expect((await ok("/v1/shared-pages", "GET", undefined, "dana")).map((s: { page: { id: string } }) => s.page.id)).toEqual(["grandchild"]);
  });
});

describe("links", () => {
  let link: string;
  const token = () => link.match(/\/p\/([\w-]+)/)![1]!;
  test("a link opens the page and the pages under it, read only, to anyone", async () => {
    const panel = await ok(access("root", "general"), "PATCH", { audience: "link", role: "view" });
    link = panel.general.link;
    expect(link).toStartWith(base + "/p/");
    const { status, text, headers } = await html(new URL(link).pathname);
    expect(status).toBe(200);
    expect(headers.get("x-robots-tag")).toContain("noindex");
    expect(headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(text).toContain("Trip plans");
    expect(text).toContain(`href="${base}/p/${token()}/child"`); // a subpage it reaches is a link
    expect(text).toContain("Restricted page"); // other and secret
    expect(text).not.toContain("Other");
    expect(text).not.toContain("Diary");
    expect(text).toContain("Can view");
    expect(text).toContain(`href="bookmarkio://open?url=${encodeURIComponent(link + "/root")}"`); // the iPhone app opens it
    expect((await html(`/p/${token()}/child`)).text).toContain("Morning walk");
    expect((await html(`/p/${token()}/grandchild`)).status).toBe(200);
  });

  test("someone invited to a subpage alone never gets the address of a link set above it", async () => {
    const asBob = await ok(access("child", "", String(users.owner!.id)), "GET", undefined, "bob");
    expect(asBob.general.audience).toBe("link");
    expect(asBob.general.link).toBeUndefined();
    expect(asBob.general.inheritedFrom).toEqual({ id: "", title: "" }); // root isn't Bob's to see
    expect(JSON.stringify(asBob)).not.toContain("Trip plans");
    expect(JSON.stringify(asBob)).not.toContain(token());
    expect((await ok(access("child"))).general.link).toContain(token()); // the owner still sees it
  });

  test("a link can't be walked to a page outside its tree, a private page or another library", async () => {
    expect((await html(`/p/${token()}/other`)).status).toBe(404);
    expect((await html(`/p/${token()}/secret`)).status).toBe(404);
    expect((await html(`/p/${token()}/missing`)).status).toBe(404);
    expect((await html(`/p/${token()}/..%2Fother`)).status).toBe(404);
    await sync("bob", "page", "child", { $alive: true, title: "Bob's own page with the same id", markdown: "bob" });
    expect((await html(`/p/${token()}/child`)).text).not.toContain("Bob's own");
    expect((await html(`/p/${"x".repeat(32)}`)).status).toBe(404);
    expect((await request(`/p/${token()}/other/blob/${hash}`)).status).toBe(404);
    expect((await request(`/p/${token()}/child/blob/${hash}`)).status).toBe(200);
    expect((await request(`/p/${token()}/grandchild/blob/${hash}`)).status).toBe(404);
    expect((await request(`/p/${token()}/child/blob/${"0".repeat(64)}`)).status).toBe(404);
  });

  test("a parent's view link never edits a subpage that has its own editable link", async () => {
    const own = (await ok(access("child", "general"), "PATCH", { audience: "link", role: "edit" })).general.link;
    const ownToken = own.match(/\/p\/([\w-]+)/)![1]!;
    expect((await html(`/p/${token()}/child`)).text).toContain("Can view");
    expect((await ok(`/v1/links/${token()}/child`, "GET", undefined, null)).role).toBe("view");
    expect((await ok(`/v1/links/${ownToken}`, "GET", undefined, null)).role).toBe("edit");
    await ok(access("child", "general"), "PATCH", { inherit: true });
  });

  test("a subpage can close itself to the link, and open again", async () => {
    await ok(access("child", "general"), "PATCH", { audience: "invited" });
    expect((await html(`/p/${token()}/child`)).status).toBe(404);
    expect((await html(`/p/${token()}/grandchild`)).status).toBe(404);
    expect((await html(new URL(link).pathname)).text).toContain("Restricted page");
    await ok(access("child", "general"), "PATCH", { inherit: true });
    expect((await html(`/p/${token()}/child`)).status).toBe(200);
  });

  test("an editable link opens the editor for anyone, and what they type reaches the owner's document", async () => {
    await ok(access("root", "general"), "PATCH", { role: "edit" });
    const { text, headers } = await html(new URL(link).pathname);
    expect(text).toContain('<div id="root"');
    expect(headers.get("cache-control")).toBe("no-store");
    expect(headers.get("referrer-policy")).toBe("no-referrer");
    expect(headers.get("content-security-policy")).toContain("default-src 'none'; script-src 'self'; style-src 'self';");
    const info = await ok(`/v1/links/${token()}`, "GET", undefined, null);
    expect(info).toEqual({
      owner: { name: "Owner", color: expect.stringMatching(/^#/) }, page: { id: "root", title: "Trip plans" }, role: "edit",
      children: [{ id: "child", title: "Day one" }], url: `${base}/p/${token()}/root`,
    });

    const owner = await open("root", "owner");
    const anyone = await open(encodeURIComponent(`link/${token()}/root`)); // as y-websocket's rooms are named
    anyone.type("From someone with the link");
    await until(() => owner.text().includes("From someone with the link"));
    // They are a guest, whatever name they send, and nobody sees the token.
    await until(() => owner.others().length === 1);
    expect(owner.others()[0]).toEqual({ id: "guest", name: "Guest", color: expect.stringMatching(/^#/) });
    expect(JSON.stringify([...owner.provider.awareness.getStates()])).not.toContain(token());
    // Someone signed in keeps their name.
    await open(`link/${token()}/root`, "carol");
    await until(() => owner.others().some((u) => u.name === "Carol"));

    // The background exchange, for an app with the page closed.
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(owner.doc));
    doc.getXmlFragment("default").push([Object.assign(new Y.XmlElement("paragraph"))]);
    const synced = await ok(`/v1/docs/link/${token()}/root/sync`, "POST", { update: toBase64(Y.encodeStateAsUpdate(doc)) }, null);
    expect(synced.conflict).toBe(false);
    expect((await ok(`/v1/docs/link/${token()}/root/markdown`, "GET", undefined, null)).markdown).toContain("From someone with the link");
  });

  test("a link gives its own pages only, on its own routes only", async () => {
    for (const id of ["other", "secret", "missing", "..%2Fother"]) {
      expect((await request(`/v1/links/${token()}/${id}`)).status).toBe(404);
      expect((await request(`/v1/docs/link/${token()}/${id}/markdown`)).status).toBe(404);
      expect((await request(`/v1/docs/link/${token()}/${id}/sync`, "POST", {})).status).toBe(404);
      expect(await refused(`link/${token()}/${id}`)).toBe(true);
    }
    expect((await request(`/v1/links/${"x".repeat(32)}`)).status).toBe(404);
    // Without an account the token opens nothing else, and the ordinary addresses stay closed.
    for (const path of ["/v1/me", "/api/pages", "/api/pages/root", "/api/bookmarks/pic", "/media/" + hash, "/v1/blobs/" + hash, access("root", "", "link"), `/v1/page-access/link/${token()}`,
      `/v1/docs/${users.owner!.id}/root/markdown`, `/v1/docs/${users.owner!.id}/root/markdown?link=${token()}`, "/v1/docs/root/markdown", "/v1/docs/link/markdown", "/v1/links/"])
      expect({ path, status: (await request(path)).status }).toEqual({ path, status: 401 });
    // Signed in, the token widens nothing but its own address.
    expect((await request(`/v1/docs/${users.owner!.id}/root/markdown?link=${token()}`, "GET", undefined, "carol")).status).toBe(404);
    // A page elsewhere can't open a socket or write with this browser's sign-in.
    const elsewhere = { origin: "https://elsewhere.example", cookie: "bookmarkio_session=" + users.carol!.cookie, "content-type": "application/json" };
    expect((await fetch(`${base}/v1/collab/link/${token()}`, { headers: { ...elsewhere, upgrade: "websocket", connection: "upgrade" } })).status).toBe(403);
    expect((await fetch(`${base}/api/docs/link/${token()}/root/sync`, { method: "POST", headers: elsewhere, body: "{}" })).status).toBe(403);
  });

  test("a link shows the bookmarks of its page, pictures too, and no others", async () => {
    await sync("owner", "bookmark", "diary-link", { $alive: true, title: "Not in any shared page", plugin: "web", url: "https://example.org/diary" });
    const shown = await ok(`/api/links/${encodeURIComponent(token() + "/root")}/bookmarks/pic`, "GET", undefined, null);
    expect(shown).toMatchObject({ title: "A photo", url: "https://example.org/photo", attachments: [{ type: "image" }] });
    expect((await fetch(base + shown.attachments[0].url)).status).toBe(200);
    for (const at of ["root/bookmarks/diary-link", "grandchild/bookmarks/pic", "other/bookmarks/pic"])
      expect({ at, status: (await request(`/api/links/${token()}/${at}`)).status }).toEqual({ at, status: 404 });
  });

  test("a view link reads the live document and can't write it; a person's own higher role still counts", async () => {
    const editing = await open(`link/${token()}/root`);
    await ok(access("root", "general"), "PATCH", { role: "view" });
    await until(() => editing.closed.length > 0);
    expect(editing.closed).toEqual([CLOSE.accessChanged]); // comes back with what the link gives now

    const owner = await open("root", "owner");
    const reader = await open(`link/${token()}/root`);
    expect(reader.text()).toContain("From someone with the link");
    reader.type("A reader's words");
    const update = toBase64(Y.encodeStateAsUpdate(reader.doc));
    expect((await request(`/v1/docs/link/${token()}/root/sync`, "POST", { update })).status).toBe(403);

    await ok(access("root", "members"), "PATCH", { email: "carol@example.test", role: "edit" });
    expect((await ok(`/v1/links/${token()}`, "GET", undefined, "carol")).role).toBe("edit");
    expect((await ok(`/v1/links/${token()}`, "GET", undefined, "owner")).role).toBe("full");
    const carol = await open(`link/${token()}/root`, "carol");
    carol.type("Carol's words");
    await until(() => owner.text().includes("Carol's words"));
    expect(owner.text()).not.toContain("A reader's words");
    await ok(access("root", "members"), "PATCH", { email: "carol@example.test", role: "remove" });
    await until(() => carol.closed.length > 0);
  });

  test("a link reset, switched off, expired or made private closes what it had open, and opens nothing again", async () => {
    await ok(access("root", "general"), "PATCH", { role: "edit" });
    const expire = () => {
      const db = new Database(file);
      db.query("UPDATE page_links SET expiresAt=? WHERE page='root'").run(Date.now() - 1);
      db.close();
    };
    for (const [stop, status, again] of [
      [() => ok(access("root", "general"), "PATCH", { audience: "invited" }), 404, () => ok(access("root", "general"), "PATCH", { audience: "link" })],
      [expire, 410, () => ok(access("root", "general"), "PATCH", { expires: "never" })],
      [() => sync("owner", "page", "root", { private: true }), 404, () => sync("owner", "page", "root", { private: false })],
      [async () => void (link = (await ok(access("root", "reset-link"), "POST")).general.link), 404, async () => {}],
    ] as const) {
      const used = token();
      const guest = await open(`link/${used}/child`);
      const owner = await open("child", "owner");
      await stop();
      await until(() => guest.closed.length > 0);
      expect(guest.closed).toEqual([CLOSE.accessChanged]);
      expect(owner.closed).toEqual([]);
      for (const path of [`/v1/links/${used}/child`, `/v1/docs/link/${used}/child/markdown`]) expect((await request(path)).status).toBe(status);
      expect(await refused(`link/${used}/child`)).toBe(true);
      await again();
    }
    // Someone else signing out leaves guests where they are; deleting the page doesn't.
    const guest = await open(`link/${token()}/grandchild`);
    await request("/v1/logout", "POST", {}, "dana");
    await Bun.sleep(50);
    expect(guest.closed).toEqual([]);
    await sync("owner", "page", "grandchild", { $alive: false });
    await until(() => guest.closed.length > 0);
    expect(guest.closed).toEqual([CLOSE.pageDeleted]);
    await sync("owner", "page", "grandchild", { $alive: true });
    await ok(access("root", "general"), "PATCH", { role: "view" });
  });

  test("an expired, switched off or reset link stops working", async () => {
    await ok(access("root", "general"), "PATCH", { expires: "1d" });
    expect((await html(new URL(link).pathname)).status).toBe(200);
    const db = new Database(file);
    db.query("UPDATE page_links SET expiresAt=? WHERE page='root'").run(Date.now() - 1000);
    db.close();
    expect((await html(new URL(link).pathname)).status).toBe(410);
    expect((await html(`/p/${token()}/child`)).status).toBe(410);
    expect((await ok(access("root"))).general.expired).toBe(true);
    await ok(access("root", "general"), "PATCH", { expires: "never" });
    expect((await html(new URL(link).pathname)).status).toBe(200);
    expect((await request(access("child", "reset-link"), "POST", {}, "owner")).status).toBe(409); // set on root, so reset there
    const next = (await ok(access("root", "reset-link"), "POST")).general.link;
    expect(next).not.toBe(link);
    expect((await html(new URL(link).pathname)).status).toBe(404);
    link = next;
    await ok(access("root", "general"), "PATCH", { audience: "invited" });
    expect((await html(new URL(link).pathname)).status).toBe(404);
    await ok(access("root", "general"), "PATCH", { audience: "link" });
    expect((await html(new URL(link).pathname)).status).toBe(200); // the same address comes back
  });

  test("a deleted page closes its link", async () => {
    await sync("owner", "page", "grandchild", { $alive: false });
    expect((await html(`/p/${token()}/grandchild`)).status).toBe(404);
    await sync("owner", "page", "grandchild", { $alive: true });
  });

  test("subpages with their own sharing are listed for the owner, and can follow the parent again", async () => {
    await ok(access("child", "general"), "PATCH", { audience: "invited" });
    const panel = await ok(access("root"));
    expect(panel.overrides.map((o: { page: { id: string } }) => o.page.id)).toContain("child");
    const restored = await ok(access("root", "restore"), "POST", { page: "child" });
    expect(restored.overrides.find((o: { page: { id: string } }) => o.page.id === "child")).toBeUndefined();
    expect((await request(access("root", "restore"), "POST", { page: "other" }, "owner")).status).toBe(404);
    // Someone with full access above, removed from the subpage, can't clear the subpage to get back in.
    await ok(access("root", "members"), "PATCH", { email: "carol@example.test", role: "full" });
    await ok(access("child", "members"), "PATCH", { email: "carol@example.test", role: "remove" });
    expect((await request(access("root", "restore", String(users.owner!.id)), "POST", { page: "child" }, "carol")).status).toBe(404);
    expect((await request(access("child", "", String(users.owner!.id)), "GET", undefined, "carol")).status).toBe(404);
    await ok(access("child", "members"), "PATCH", { email: "carol@example.test", role: "inherit" });
    await ok(access("root", "members"), "PATCH", { email: "carol@example.test", role: "remove" });
    // A subpage made private keeps what it set, but nobody but the owner hears of it.
    await ok(access("grandchild", "general"), "PATCH", { audience: "invited" });
    await sync("owner", "page", "child", { private: true });
    const asOwner = await ok(access("root"));
    expect(asOwner.overrides.map((o: { page: { id: string } }) => o.page.id)).toContain("grandchild");
    await ok(access("root", "members"), "PATCH", { email: "carol@example.test", role: "full" });
    const asCarol = await ok(access("root", "", String(users.owner!.id)), "GET", undefined, "carol");
    expect(JSON.stringify(asCarol.overrides)).not.toContain("grandchild");
    expect(JSON.stringify(asCarol)).not.toContain("Lunch spots");
    await sync("owner", "page", "child", { private: false });
    await ok(access("root", "members"), "PATCH", { email: "carol@example.test", role: "remove" });
    await ok(access("grandchild", "general"), "PATCH", { inherit: true });
  });
});

describe("publishing", () => {
  test("a published page shows its subpages only when they're published too", async () => {
    const share = await ok("/v1/shares", "POST", { kind: "page", targetId: "root", slug: "trip" });
    expect(share.subpages).toBe(false);
    const top = await html("/s/trip");
    expect(top.status).toBe(200);
    expect(top.text).toContain("Trip plans");
    expect(top.text).toContain("Restricted page");
    expect(top.headers.get("x-robots-tag")).toContain("noindex");
    expect((await html("/s/trip/page/child")).status).toBe(404);
    await ok("/v1/shares/" + share.id, "PATCH", { subpages: true, indexing: true, description: "Our spring plans" });
    const again = await html("/s/trip");
    expect(again.headers.get("x-robots-tag")).toBeNull();
    expect(again.text).toContain(`href="${base}/s/trip/page/child"`);
    expect(again.text).toContain('<meta name="description" content="Our spring plans">');
    expect((await html("/s/trip/page/child")).text).toContain("Morning walk");
    expect((await html("/s/trip/page/secret")).status).toBe(404);
    expect((await html("/s/trip/page/other")).status).toBe(404);
    expect((await request(`/s/trip/page/child/blob/${hash}`)).status).toBe(200);
    expect((await html("/s/trip/rss.xml")).status).toBe(404);
  });

  test("a shared or published database shows its rows: bookmarks added by hand, what its sources bring, and its pages", async () => {
    const saved = (id: string, title: string, fields: Record<string, unknown> = {}) =>
      sync("owner", "bookmark", id, { $alive: true, title, plugin: "web", url: "https://example.org/" + id, savedAt: "2026-02-01T00:00:00.000Z", ...fields });
    await saved("by-hand", "Picked by hand");
    await saved("tagged", "Tagged for reading", { "tag:reading": true });
    await saved("left-out", "Taken out", { "tag:reading": true });
    await saved("unrelated", "Never in it");
    await sync("owner", "page", "shelf", {
      $alive: true, kind: "database", title: "Reading shelf", parentId: null, markdown: "", position: 9,
      createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
      database: { sources: [{ id: "s1", kind: "library", filters: [{ tag: "reading" }] }], items: ["by-hand"], removed: ["left-out"], properties: [], values: {}, views: [{ id: "v1", name: "All", layout: "table" }] },
    });
    await page("shelf-row", "A page row", "shelf");
    const share = await ok("/v1/shares", "POST", { kind: "page", targetId: "shelf", slug: "shelf" });
    const published = (await html("/s/shelf")).text;
    for (const shown of ["Reading shelf", "Picked by hand", "Tagged for reading", "A page row"]) expect(published).toContain(shown);
    for (const hidden of ["Taken out", "Never in it"]) expect(published).not.toContain(hidden);
    expect((await html("/s/shelf/page/shelf-row")).status).toBe(200); // a row opens, though subpages are off
    expect((await request("/v1/shares/" + share.id, "DELETE", undefined, "owner")).status).toBe(204);
    // The same rows by invite.
    await ok(access("shelf", "invite"), "POST", { emails: ["bob@example.test"], role: "view" });
    const invited = (await html(`/page/${users.owner!.id}/shelf`, "bob")).text;
    expect(invited).toContain("Tagged for reading");
    expect(invited).toContain("Can view");
    await ok(access("shelf", "members"), "PATCH", { email: "bob@example.test", role: "remove" });
  });

  test("a published database shows its bookmarks' notes when the publication includes them", async () => {
    await sync("owner", "bookmark", "by-hand", { note: "Read this one first." });
    const share = await ok("/v1/shares", "POST", { kind: "page", targetId: "shelf", slug: "shelf-notes" });
    expect((await html("/s/shelf-notes")).text).not.toContain("Read this one first.");
    await ok("/v1/shares/" + share.id, "PATCH", { includeNotes: true });
    expect((await html("/s/shelf-notes")).text).toContain("Read this one first.");
    expect((await request("/v1/shares/" + share.id, "DELETE", undefined, "owner")).status).toBe(204);
  });

  test("a folder publishes as its pages", async () => {
    await sync("owner", "page", "trips", { $alive: true, kind: "folder", title: "Trips folder", parentId: null, markdown: "", position: 10,
      createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" });
    await page("lisbon", "Lisbon in May", "trips", "Trams and custard tarts.");
    await page("lisbon-food", "Lisbon food", "lisbon", "Bifanas.");
    await ok("/v1/shares", "POST", { kind: "page", targetId: "trips", slug: "trips" });
    const top = await html("/s/trips");
    expect(top.status).toBe(200);
    expect(top.text).toContain("Trips folder");
    expect(top.text).toContain(`href="${base}/s/trips/page/lisbon"`);
    expect((await html("/s/trips/page/lisbon")).text).toContain("Trams and custard tarts.");
    expect((await html("/s/trips/page/lisbon-food")).status).toBe(404); // deeper pages wait for subpages
  });
});
