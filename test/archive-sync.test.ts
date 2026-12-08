import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Bookmark } from "../src/contracts";

test("desktop and web libraries sync edits and open archived content after its origin goes offline", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bookmarkio-archive-sync-"));
  const children: Bun.Subprocess[] = [];
  async function start(args: string[], env: Record<string, string>) {
    const process = Bun.spawn([Bun.which("bun")!, ...args], {
      env: { ...Bun.env, ...env },
      stdout: "pipe",
      stderr: "inherit",
    });
    children.push(process);
    let output = "";
    for await (const chunk of process.stdout) {
      output += new TextDecoder().decode(chunk);
      const address = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (address) return address;
    }
    throw new Error("Service did not start: " + output);
  }
  const image = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+javsAAAAASUVORK5CYII=",
    "base64",
  );
  const origin = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) =>
      new URL(req.url).pathname === "/sky.png"
        ? new Response(image, { headers: { "content-type": "image/png" } })
        : new Response(
            '<!doctype html><html><head><title>Field notes</title><meta property="og:image" content="/sky.png"></head><body><article><h1>Field notes</h1><p>' +
              "The astronomers recorded heliospheric turbulence far beyond the reach of the planetary observatory. ".repeat(8) +
              '</p><img src="/sky.png" alt="Sky chart"></article></body></html>',
            { headers: { "content-type": "text/html" } },
          ),
  });
  async function json(url: string, body?: unknown) {
    const response = await fetch(
      url,
      body === undefined
        ? undefined
        : {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          },
    );
    if (!response.ok) throw new Error(await response.text());
    return response.json();
  }
  async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean) {
    const stop = Date.now() + 15_000;
    let value = await read();
    while (!ready(value) && Date.now() < stop) {
      await Bun.sleep(100);
      value = await read();
    }
    return value;
  }
  try {
    const remote = await start(["sync-server/index.ts"], {
      HOST: "127.0.0.1",
      PORT: "0",
      SYNC_DATABASE: join(dir, "relay.sqlite"),
    });
    const device = (name: string) =>
      start(["-e", 'import {outbound} from "./src/outbound"; outbound.allowPrivate=true; await import("./src/main");'], {
        BOOKMARKEST_HOME: join(dir, name),
        BOOKMARKEST_PLUGINS: resolve("plugins"),
        BOOKMARKEST_PORT: "0",
        NODE_ENV: "production",
      });
    const first = await device("first");
    const second = await device("second");
    const video = {
      id: "youtube:lecture0001", accountId: "youtube", plugin: "youtube", externalId: "lecture0001",
      url: "https://www.youtube.com/watch?v=lecture0001", title: "Lecture", text: "", savedAt: new Date().toISOString(),
      transcript: [{ start: 83, end: 91, text: "The bathymetric survey starts here." }],
      attachments: [
        { type: "image", url: "/media/web/missing.jpg", path: "web/missing.jpg" },
        { type: "image", url: "https://example.org/lecture.jpg", path: "web/missing-preview.jpg" },
      ], collections: [], tags: [], meta: {},
    };
    const seed = Bun.spawnSync([Bun.which("bun")!, "-e",
      'import { store } from "./src/store"; store.saveBookmark(JSON.parse(process.argv[1]));', JSON.stringify(video)],
      { env: { ...Bun.env, BOOKMARKEST_HOME: join(dir, "first") } });
    if (seed.exitCode) throw new Error(seed.stderr.toString());
    const article: Bookmark = await json(first + "/api/bookmarks", {
      url: origin.url.href,
      note: "Field notes",
    });
    expect(article.article?.markdown).toContain("heliospheric turbulence");
    const detail = (base: string, id: string): Promise<Bookmark> => json(base + "/api/bookmarks/" + encodeURIComponent(id));
    await until(
      () => detail(first, article.id),
      (b) => !!b.attachments[0]?.path,
    );
    const { page } = await json(first + "/api/bookmarks/" + encodeURIComponent(article.id) + "/clips", {
      text: "heliospheric turbulence",
      destination: { kind: "new", title: "Observation" },
    });
    origin.stop(true);
    const form = new FormData();
    const pdf = Bun.file(join(import.meta.dir, "fixtures/document.pdf"));
    form.set("file", pdf, "fieldwork.pdf");
    const uploaded = await fetch(first + "/api/files", {
      method: "POST",
      body: form,
    });
    expect(uploaded.status).toBe(200);
    const [file] = (await uploaded.json()) as Bookmark[];
    expect(
      await until(
        async () => (await json(first + "/api/bookmarks/" + encodeURIComponent(file!.id))).pdf?.status,
        (s) => s === "searchable",
      ),
    ).toBe("searchable");
    const collection = await json(first + "/api/collections", { name: "Expedition" });
    const view = await json(first + "/api/views", { name: "Expedition inbox", query: "status=inbox&notTag=hidden&customCollection=" + collection.id });
    expect(view.count).toBe(0);
    const login = {
      remote,
      email: "reader@example.test",
      password: "temporary-reader-login",
    };
    await json(first + "/api/device-sync/connect", {
      ...login,
      register: true,
    });
    await json(first + "/api/device-sync/sync", {});
    await json(second + "/api/device-sync/connect", {
      ...login,
      register: false,
    });
    await json(second + "/api/device-sync/sync", {});
    for (const [term, id] of [
      ["heliospheric", article.id],
      ["nyctographic", file!.id],
    ]) {
      expect(
        await until(
          async () => (await json(second + "/api/bookmarks?q=" + term)).map((b: Bookmark) => b.id),
          (ids) => ids.includes(id),
        ),
      ).toContain(id);
    }
    expect((await detail(second, video.id)).attachments).toEqual([{ type: "image", url: "https://example.org/lecture.jpg" }]);
    expect(await json(second + "/api/views")).toContainEqual(view);
    const saved = await detail(second, article.id);
    expect(saved.article).toEqual(article.article);
    expect(await (await fetch(second + "/media/" + saved.attachments[0]!.path)).bytes()).toEqual(new Uint8Array(image));
    const web = async (path: string, cookie: string, method = "GET", body?: unknown) => fetch(remote + path, {
      method, headers: { cookie, origin: remote, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const session = async (path: string, email: string) => {
      const response = await web(path, "", "POST", { email, password: login.password });
      expect(response.status).toBe(200);
      return response.headers.getSetCookie()[0]!.split(";")[0]!;
    };
    const reader = await session("/web/login", login.email);
    const other = await session("/web/register", "other@example.test");
    const library = async (path: string, method = "GET", body?: unknown) => {
      const res = await web("/v1/library/" + path, reader, method, body);
      if (!res.ok) throw new Error(res.status + " " + await res.text());
      return res.json();
    };
    const [hosted] = (await library("bookmarks?q=heliospheric")).items;
    expect((await library("bookmarks?q=" + encodeURIComponent("astronomers turbulence"))).items[0].id).toBe(hosted.id);
    expect((await library("bookmarks?q=" + encodeURIComponent('"astronomers turbulence"'))).total).toBe(0);
    expect((await library("bookmarks?q=" + encodeURIComponent('"heliospheric turbulence"'))).items[0].id).toBe(hosted.id);
    const articlePath = "bookmark?id=" + encodeURIComponent(hosted.id);
    const archived = await library(articlePath);
    expect(archived.article.markdown).toContain("heliospheric turbulence");
    const imagePath = archived.attachments[0].href;
    expect(await (await web(imagePath, reader)).bytes()).toEqual(new Uint8Array(image));
    const part = await fetch(remote + imagePath, {headers:{cookie:reader, range:"bytes=1-4"}});
    expect(part.status).toBe(206);
    expect(part.headers.get("content-type")).toBe("image/png");
    expect(await part.bytes()).toEqual(new Uint8Array(image.subarray(1, 5)));
    expect((await web(imagePath, other)).status).toBe(404);
    expect((await web("/v1/library/" + articlePath, other)).status).toBe(404);
    expect((await (await web("/v1/library/bookmarks?q=heliospheric", other)).json()).total).toBe(0);
    expect((await library("bookmarks?q=nyctographic")).total).toBe(1);
    const [moment] = (await library("bookmarks?q=bathymetric")).items;
    expect(moment.url).toBe(video.url);
    expect(moment.moments).toEqual(video.transcript);
    expect((await library("page?id=" + encodeURIComponent(page.id))).markdown).toContain("heliospheric turbulence");

    await json(first + "/api/device-sync/disconnect", {});
    const localEdit = await fetch(first + "/api/bookmarks/" + encodeURIComponent(article.id), {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ note: "Desktop observation. Field notes" }),
    });
    expect(localEdit.ok).toBe(true);
    await library(articlePath, "PATCH", { note: "Field notes. Mobile annotation", baseNote: "Field notes", addTags: ["mobile"], archived: true });
    const mobileURL = "https://example.test/mobile";
    for (let i = 0; i < 2; i++) await library("bookmarks", "POST", { url: mobileURL, title: "Mobile capture", collection: collection.id });
    expect((await library("bookmarks?collection=" + encodeURIComponent(collection.id))).items.map((b:Bookmark) => b.url)).toEqual([mobileURL]);
    expect(await (await web("/v1/views", reader)).json()).toContainEqual({ ...view, count: 1 });
    expect(await (await web("/v1/views", other)).json()).toEqual([]);
    expect((await library("bookmarks?view=" + view.id)).items.map((b: Bookmark) => b.url)).toEqual([mobileURL]);
    const mobilePage = await library("pages", "POST", { title: "Field log", markdown: "Notes from mobile" });
    await json(first + "/api/device-sync/connect", { ...login, register: false });
    await json(first + "/api/device-sync/sync", {});
    const rename = await fetch(first + "/api/views/" + view.id, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Mobile captures" }),
    });
    expect(await rename.json()).toEqual({ ...view, name: "Mobile captures", count: 1 });
    await json(first + "/api/device-sync/sync", {});
    expect(await (await web("/v1/views", reader)).json()).toContainEqual({ ...view, name: "Mobile captures", count: 1 });
    expect((await fetch(first + "/api/views/" + view.id, { method: "DELETE" })).ok).toBe(true);
    await json(first + "/api/device-sync/sync", {});
    expect(await (await web("/v1/views", reader)).json()).toEqual([]);
    const merged = await detail(first, article.id);
    expect(merged.archived).toBe(true);
    expect(merged.tags).toContain("mobile");
    expect((await library("bookmarks?status=archive&tag=mobile")).items.map((b: Bookmark) => b.id)).toEqual([hosted.id]);
    expect(merged.note).toBe("Desktop observation. Field notes. Mobile annotation");
    const stale = await web("/v1/library/" + articlePath, reader, "PATCH", { note: "Replacement", baseNote: "Field notes" });
    expect(stale.status).toBe(409);
    expect((await library(articlePath)).note).toBe(merged.note);
    expect((await json(first + "/api/bookmarks")).filter((b: Bookmark) => b.url === mobileURL)).toHaveLength(1);
    expect((await json(first + "/api/pages/" + mobilePage.id)).markdown).toBe("Notes from mobile");
    const reshared = await library("bookmarks", "POST", { url: "https://youtu.be/lecture0001?t=83", title: "Lecture" });
    expect(reshared.id).toBe(moment.id);
    expect((await library("bookmark?id=" + encodeURIComponent(reshared.id))).transcript).toEqual(video.transcript);
    const mobileVideo = await library("bookmarks", "POST", { url: "https://youtu.be/lecture0002", title: "A second lecture" });
    const canonical = await library("bookmarks", "POST", { url: "https://www.youtube.com/watch?v=lecture0002", title: "A second lecture" });
    expect(canonical.id).toBe(mobileVideo.id);
    await json(first + "/api/device-sync/sync", {});
    expect((await json(first + "/api/bookmarks")).filter((b: Bookmark) => b.externalId === "lecture0002")).toHaveLength(1);
    const syncedPage = await json(second + "/api/pages/" + page.id);
    expect(syncedPage.markdown).toBe(page.markdown);
    const copy = (await json(second + "/api/bookmarks/" + encodeURIComponent(file!.id))) as Bookmark;
    expect(copy.pdf).toMatchObject({ pages: 2, status: "searchable" });
    expect(await (await fetch(second + "/media/" + copy.attachments[0]!.path)).arrayBuffer()).toEqual(await pdf.arrayBuffer());
  } finally {
    origin.stop(true);
    for (const child of children) child.kill();
    await Promise.all(children.map((c) => c.exited));
    await rm(dir, { recursive: true, force: true });
  }
}, 45_000);
