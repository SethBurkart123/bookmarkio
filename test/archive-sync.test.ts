import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Bookmark } from "../src/contracts";

test("a second device can find and open a saved article and PDF with the original site offline", async () => {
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
    const article: Bookmark = await json(first + "/api/bookmarks", {
      url: origin.url.href,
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
    const saved = await detail(second, article.id);
    expect(saved.article).toEqual(article.article);
    expect(await (await fetch(second + "/media/" + saved.attachments[0]!.path)).bytes()).toEqual(new Uint8Array(image));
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
