import { expect, mock, test } from "bun:test";
import { join } from "node:path";
import web, { type Meta as WebMeta } from "../plugins/web";
import type { Bookmark } from "../src/contracts";
import { fileHandoff, readHandoff, merge } from "../src/links";
import { HOME, paths } from "../src/paths";
import { store } from "../src/store";
import { makeEnrichCtx } from "./plugin-helper";

test("handoff reads merge public previews and retire dead links without losing browser filings", async () => {
  await Bun.write(join(paths.plugins, "web.ts"), `export { default } from "${join(import.meta.dir, "../plugins/web.ts")}";`);
  const hits: string[] = [];
  const site = Bun.serve({ port: 0, fetch(req) {
    const path = new URL(req.url).pathname;
    hits.push(path);
    return path === "/gone" ? new Response(null, { status: 404 }) : new Response(
      '<meta property="og:title" content="Article"><meta property="og:image" content="/art.jpg"><meta property="og:description" content="Abstract"><meta property="og:site_name" content="Journal">',
      { headers: { "content-type": "text/html" } });
  } });
  try {
    async function file(path: string) {
      const item = { handoff: true as const, url: new URL(path, site.url).href, title: "Browser title", folder: ["Work"] };
      const { bookmark } = await fileHandoff(item, { id: "brave", plugin: "brave" }, "Bookmarks", [web]);
      expect(bookmark.needsPageRead).toBe(true);
      return bookmark;
    }
    const live = await file("article");
    const dead = await file("gone");
    store.saveBookmark({ ...live, tags: ["tag"], note: "keep" });
    expect(hits).toEqual([]);
    // The old handoff format has the filing but no marker.
    store.saveBookmark({ ...dead, needsPageRead: undefined });
    const runner = Bun.spawn([process.execPath, "-e", `
      import { outbound } from "./src/outbound";
      import { startEnrich } from "./src/enrich";
      import { store } from "./src/store";
      outbound.allowPrivate = true;
      startEnrich({ upsert: async () => {} }, {}, 0);
      const ids = process.argv.slice(1);
      while (ids.some(id => store.bookmark(id)?.needsPageRead)) await Bun.sleep(5);
    `, live.id, dead.id], { env: { ...process.env, BOOKMARKEST_HOME: HOME }, timeout: 3000 });
    expect(await runner.exited).toBe(0);
    expect(store.bookmark(live.id)?.text).toBe("Abstract");
    expect(store.bookmark(live.id)).toMatchObject({ title: "Article", tags: ["tag"], note: "keep", savedAt: live.savedAt,
      attachments: [{ type: "image", url: new URL("art.jpg", site.url).href }],
      meta: { siteName: "Journal", favicon: new URL("favicon.ico", site.url).href } });
    expect(store.bookmark(live.id)?.needsPageRead).toBeUndefined();
    expect(store.memberships(live.id)).toEqual([{ account: "brave", plugin: "brave", collection: "Bookmarks", folder: ["Work"] }]);
    expect(store.bookmark(dead.id)?.title).toBe("Browser title");
    expect(hits.sort()).toEqual(["/article", "/gone"]);
  } finally {
    site.stop(true);
  }
});

test("web requests a screenshot only when the page supplies no preview image", async () => {
  const site = Bun.serve({ port: 0, fetch(req) {
    const tags: Record<string, string> = { "/og": '<meta property="og:image" content="/preview.jpg">', "/twitter": '<meta name="twitter:image" content="/preview.jpg">' };
    return new Response(tags[new URL(req.url).pathname] ?? "<title>Plain page</title>", { headers: { "content-type": "text/html" } });
  } });
  try {
    for (const path of ["og", "twitter", "plain"]) {
      const url = new URL(path, site.url).href;
      const { bookmark } = await fileHandoff({ handoff: true, url }, { id: "browser", plugin: "browser" }, "Imported", [web]);
      const read = await readHandoff(bookmark, web);
      const capture = mock(async () => undefined);
      await web.enrich!(merge(bookmark, read!) as Bookmark<WebMeta>, makeEnrichCtx({ screenshot: capture }));
      expect(capture).toHaveBeenCalledTimes(path === "plain" ? 1 : 0);
    }
  } finally {
    site.stop(true);
  }
});
