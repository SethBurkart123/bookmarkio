import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSyncServer, type SyncServer } from "../sync-server/server";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+javsAAAAASUVORK5CYII=", "base64");
let dir: string, sync: SyncServer, token: string;
const request = (path: string, init: RequestInit = {}, headers: Record<string, string> = { authorization: "Bearer " + token }) =>
  fetch(sync.url + path, { ...init, headers });
const get = async (path: string) => (await request(path)).json();
const send = async (path: string, method: string, data?: unknown) =>
  (await request(path, { method, body: data === undefined ? undefined : JSON.stringify(data) },
    { authorization: "Bearer " + token, "content-type": "application/json" })).json();
function upload(files: [string, BlobPart, string][], fields: Record<string, string> = {}, headers?: Record<string, string>) {
  const form = new FormData();
  for (const [name, data, type] of files) form.append("file", new File([data], name, { type }));
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  return request("/api/files", { method: "POST", body: form }, headers);
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "bookmarkio-files-"));
  sync = await createSyncServer({ database: join(dir, "db"), port: 0, embedded: true });
  const account = { email: "files@example.test", password: "a long enough password" };
  token = (await (await fetch(sync.url + "/v1/register", { method: "POST", body: JSON.stringify(account) })).json()).token;
});
afterAll(async () => {
  await sync?.stop();
  await rm(dir, { recursive: true, force: true });
});

test("an upload is one post however often it is sent, and comes back once deleted", async () => {
  const [post] = await (await upload([["shot.png", png, "image/png"]], { tags: "Travel, maps", note: "first" })).json();
  expect(post).toMatchObject({ plugin: "files", title: "shot.png", note: "first", tags: ["Travel", "maps"], collections: ["Added"] });
  expect(post.view.blocks[0]).toMatchObject({ kind: "file", name: "shot.png" });
  expect((await request(post.url)).headers.get("content-type")).toBe("image/png");

  const [again] = await (await upload([["copy.png", png, "image/png"]], { note: "second" })).json();
  expect(again).toMatchObject({ id: post.id, note: "first" });
  expect(await get("/api/bookmarks")).toHaveLength(1);

  await send("/api/bookmarks/" + encodeURIComponent(post.id), "DELETE");
  expect(await get("/api/bookmarks")).toHaveLength(0);
  await upload([["shot.png", png, "image/png"]]);
  expect(await get("/api/bookmarks")).toHaveLength(1);
});

test("uploads are limited and refuse cross-site cookie posts", async () => {
  const many = Array.from({ length: 21 }, (_, i): [string, string, string] => [i + ".txt", String(i), "text/plain"]);
  expect((await upload(many)).status).toBe(400);
  expect((await upload([])).status).toBe(400);
  const cookie = "bookmarkio_session=" + token;
  const note: [string, string, string][] = [["a.txt", "a", "text/plain"]];
  expect((await upload(note, {}, { cookie, origin: "https://other.example" })).status).toBe(403);
  expect((await upload(note, {}, { cookie, origin: sync.url })).status).toBe(200);
  expect((await request("/api/bookmarks", { method: "POST", body: new FormData() }, { cookie, origin: sync.url })).status).toBe(415);
});

test("a bulk edit changes the posts still there and skips the rest", async () => {
  const ids: string[] = (await (await upload([["b.txt", "b", "text/plain"], ["c.txt", "c", "text/plain"]], { tags: "old" })).json()).map((b: { id: string }) => b.id);
  const edit = { ids: [...ids, "bookmark:gone"], archived: true, addTags: ["read"], removeTags: ["old"] };
  expect(await send("/api/bookmarks/bulk", "POST", edit)).toEqual({ count: 2 });
  expect(await get("/api/bookmarks/" + encodeURIComponent(ids[0]!))).toMatchObject({ archived: true, tags: ["read"] });
  expect(await send("/api/bookmarks/bulk", "POST", { ids: [ids[0], "bookmark:gone"], delete: true })).toEqual({ count: 1 });
  expect((await request("/api/bookmarks/" + encodeURIComponent(ids[0]!))).status).toBe(404);
});

test("a synced copy has no qualities to choose from", async () => {
  const [post] = await (await upload([["d.txt", "d", "text/plain"]])).json();
  const at = "/api/bookmarks/" + encodeURIComponent(post.id) + "/media/qualities?index=";
  expect(await get(at + "0")).toEqual([]);
  expect((await request(at + "x")).status).toBe(400);
  expect((await request("/api/bookmarks/bookmark%3Agone/media/qualities?index=0")).status).toBe(404);
});

test("storage reports the blobs kept, by source account", async () => {
  const usage = await get("/api/media/usage");
  expect(usage.accounts.files).toBeGreaterThan(png.length);
  expect(usage.total).toBeGreaterThanOrEqual(usage.accounts.files);
  expect(await get("/api/media/policy")).toEqual({ enabled: false, images: false, videos: false, other: false, maxMb: 0 });
});

test("creators carry a face, and the author and collection filters pick their posts", async () => {
  const stamp = "0000000000000001-00000000-0000-4000-8000-000000000000";
  const fields = { $alive: true, plugin: "x", author: "Ada Lovelace", savedAt: "2026-01-01", meta: { author: { avatar: "https://x.test/ada.jpg" } }, "filing:[\"x\",\"x\",\"Likes\",[]]": true };
  await send("/v1/exchange", "POST", { cursor: 0, changes: Object.entries(fields).map(([field, value]) => ({ entity: "bookmark", id: "bookmark:ada", field, value, stamp })) });
  expect(await get("/api/creators?q=love&limit=5")).toEqual([{ plugin: "x", author: "Ada Lovelace", count: 1, avatar: "https://x.test/ada.jpg" }]);
  for (const query of ["plugin=x&collection=Likes", "collection=Likes", "plugin=x&author=Ada%20Lovelace", "authorHas=LOVE", "scope=x/Likes"])
    expect((await get("/api/bookmarks?" + query)).map((b: { id: string }) => b.id)).toEqual(["bookmark:ada"]);
});
