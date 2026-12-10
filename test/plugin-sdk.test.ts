import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import youtube from "../plugins/youtube";
import {
  blocks,
  html,
  normalizeView,
  type Access,
  type Bookmark,
  type Item,
  type Plugin,
} from "../src/contracts";
import { fileHandoff, merge, normalizeItem, resolveLink } from "../src/links";
import { paths } from "../src/paths";
import { clearPluginCache } from "../src/plugins";
import { createPublicContext, definePlugin } from "../src/sdk";
import { validateItem, validateView } from "../src/view";
import { renderViewToHtml } from "../src/server/view-html";
import { serve, type Deps } from "../src/server";
import { store } from "../src/store";
import { renderHtml, renderView } from "./plugin-helper";

const sampleBookmark = (overrides: Partial<Bookmark> = {}): Bookmark => ({
  id: "sdk:1",
  accountId: "sdk",
  plugin: "sdk",
  externalId: "1",
  url: "https://sdk.example/item/1",
  title: "SDK Item",
  text: "Body text",
  savedAt: "2026-01-01T00:00:00.000Z",
  attachments: [],
  meta: {},
  collections: ["Added"],
  tags: ["keep"],
  ...overrides,
});

test("partial custom UI ({ kind: 'custom', html }) mixes with semantic blocks and escapes hostile content", () => {
  const hostile = '<img src=x onerror="alert(1)"><script>pwn()</script>';
  const plugin = definePlugin({
    id: "partial-custom",
    name: "Partial Custom",
    render(b, view) {
      return {
        blocks: blocks(
          { kind: "title", text: b.title ?? "Untitled" },
          { kind: "custom", html: html`<div class="widget" data-mode="${view}">${b.text}</div>` },
          { kind: "metrics", items: [{ icon: "star", value: 42, label: "Stars" }] },
        ),
      };
    },
  });

  const b = sampleBookmark({ title: hostile, text: hostile });
  const serialized = renderView(plugin, b, "detail");
  expect(serialized.blocks).toHaveLength(3);
  expect(serialized.blocks[1]).toEqual({
    kind: "custom",
    html: '<div class="widget" data-mode="detail">&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&lt;script&gt;pwn()&lt;/script&gt;</div>',
  });
  // JSON-safe serialization round-trip (no Html class instances remain).
  expect(JSON.parse(JSON.stringify(serialized))).toEqual(serialized);

  const out = renderHtml(plugin, b, "detail");
  expect(out).toContain('<article class="bmk-view">');
  expect(out).toContain('<div class="widget" data-mode="detail">');
  expect(out).toContain("42");
  expect(out).not.toContain("<img src=x");
  expect(out).not.toContain("<script>");
  expect(out).toContain("&lt;img src=x onerror=");
});

test("full Html custom UI and string returns normalize to custom blocks and escape interpolated values", () => {
  const hostile = '<svg onload="alert(1)">';
  const htmlPlugin = definePlugin({
    id: "full-html",
    name: "Full Html",
    render(b, mode) {
      return html`<section class="custom-${mode}"><h2>${b.title}</h2><p>${b.text}</p></section>`;
    },
  });

  const b = sampleBookmark({ title: hostile, text: "safe & sound" });
  const normalized = normalizeView(htmlPlugin.render(b, "card"));
  expect(normalized).toEqual({
    blocks: [{
      kind: "custom",
      html: '<section class="custom-card"><h2>&lt;svg onload=&quot;alert(1)&quot;&gt;</h2><p>safe &amp; sound</p></section>',
    }],
  });

  const out = String(renderViewToHtml(normalized, b, "card"));
  expect(out).toBe('<article class="bmk-view"><section class="custom-card"><h2>&lt;svg onload=&quot;alert(1)&quot;&gt;</h2><p>safe &amp; sound</p></section></article>');
  expect(out).not.toContain("<svg onload");

  const stringView = normalizeView("<p>plain</p>");
  expect(stringView).toEqual({ blocks: [{ kind: "custom", html: "<p>plain</p>" }] });
  expect(String(renderViewToHtml(stringView, b, "detail"))).toBe('<article class="bmk-view"><p>plain</p></article>');
});

test("match() and probe() separation: deterministic match skips probe; unmatched URL invokes probe; bulk handoff skips probe", async () => {
  const calls = ((globalThis as any).__sdkMatchProbeCalls = { matchRead: 0, probe: 0 });
  const matcherFile = join(paths.plugins, "sdkmatch.ts");
  const proberFile = join(paths.plugins, "sdkprobe.ts");
  const webFile = join(paths.plugins, "web.ts");

  await Bun.write(webFile, `export { default } from "${join(import.meta.dir, "../plugins/web.ts")}";`);
  await Bun.write(
    matcherFile,
    `export default {
      id: "sdkmatch",
      name: "SDK Match",
      match(url) {
        return url.pathname.startsWith("/matched/") ? { externalId: url.pathname.slice(9), url: url.href } : undefined;
      },
      async read(url) {
        globalThis.__sdkMatchProbeCalls.matchRead++;
        return { externalId: url.pathname.slice(9), url: url.href, title: "Matched", text: "from match" };
      },
      render: () => "",
    };`,
  );
  await Bun.write(
    proberFile,
    `export default {
      id: "sdkprobe",
      name: "SDK Probe",
      async probe(url) {
        globalThis.__sdkMatchProbeCalls.probe++;
        if (!url.pathname.startsWith("/probed/")) return;
        return { externalId: url.pathname.slice(8), url: url.href, title: "Probed", text: "from probe" };
      },
      render: () => "",
    };`,
  );
  clearPluginCache();

  const site = Bun.serve({
    port: 0,
    fetch: () => new Response("<title>Fallback page</title>", { headers: { "content-type": "text/html" } }),
  });

  try {
    // 1. Deterministic match() claims /matched/1 without running probe().
    const matched = await resolveLink(`${site.url.origin}/matched/1`, {} as Access, true);
    expect(matched.bookmark).toMatchObject({ plugin: "sdkmatch", externalId: "1", title: "Matched", text: "from match" });
    expect(calls.matchRead).toBe(1);
    expect(calls.probe).toBe(0);

    // 2. Unmatched URL /probed/2 runs probe() and lets sdkprobe claim it.
    const probed = await resolveLink(`${site.url.origin}/probed/2`, {} as Access, true);
    expect(probed.bookmark).toMatchObject({ plugin: "sdkprobe", externalId: "2", title: "Probed", text: "from probe" });
    expect(calls.probe).toBe(1);

    // 3. Bulk fileHandoff uses match() synchronously and never invokes probe() or read().
    const beforeRead = calls.matchRead;
    const beforeProbe = calls.probe;
    const plugins: Plugin<any>[] = [
      (await import(`${matcherFile}?v=1`)).default,
      (await import(`${proberFile}?v=1`)).default,
      (await import(`${webFile}?v=1`)).default,
    ];
    const handoffMatched = await fileHandoff(
      { handoff: true, url: `${site.url.origin}/matched/9`, title: "From browser" },
      { id: "br", plugin: "br" },
      "Bookmarks",
      plugins,
    );
    expect(handoffMatched.bookmark).toMatchObject({ plugin: "sdkmatch", externalId: "9", title: "From browser", needsPageRead: true });
    const handoffUnmatched = await fileHandoff(
      { handoff: true, url: `${site.url.origin}/probed/9`, title: "Unmatched in bulk" },
      { id: "br", plugin: "br" },
      "Bookmarks",
      plugins,
    );
    expect(handoffUnmatched.bookmark.plugin).toBe("web");
    expect(calls.matchRead).toBe(beforeRead);
    expect(calls.probe).toBe(beforeProbe);
    store.deleteAccount("sdkmatch");
    store.deleteAccount("web");
  } finally {
    site.stop(true);
    rmSync(matcherFile, { force: true });
    rmSync(proberFile, { force: true });
    clearPluginCache();
  }
});

test("merge() hook customizes refresh merging while preserving savedAt, tags, note, and saved media", () => {
  const stored = sampleBookmark({
    externalId: "orig-id",
    savedAt: "2026-01-01T00:00:00.000Z",
    note: "keep my note",
    tags: ["keep"],
    collections: ["Saved"],
    attachments: [{ type: "image", url: "https://cdn.example/pic.jpg", path: "sdk/pic.jpg", bytes: 42 }],
    meta: { replies: [{ id: "r1", text: "kept reply" }], likes: 10 },
  });
  const fresh: Item = {
    externalId: "ignored-new-id",
    url: stored.url,
    title: "Updated title",
    text: "Updated body",
    creator: { name: "Ada Lovelace", avatar: "https://cdn.example/ada.png" },
    site: { name: "SDK Site" },
    savedAt: "2030-01-01T00:00:00.000Z",
    attachments: [{ type: "image", url: "https://cdn2.example/pic.jpg" }],
    meta: { likes: 99 },
  };
  const plugin = definePlugin({
    id: "sdk",
    name: "SDK",
    merge(prev, next) {
      return {
        meta: {
          ...next.meta,
          replies: (prev.meta as any).replies,
          merged: true,
        },
      };
    },
    render: () => "",
  });

  const merged = merge(stored, fresh, plugin);
  expect(merged.externalId).toBe("orig-id");
  expect(merged.savedAt).toBe("2026-01-01T00:00:00.000Z");
  expect(merged.note).toBe("keep my note");
  expect(merged.tags).toEqual(["keep"]);
  expect(merged.collections).toEqual(["Saved"]);
  expect(merged.author).toBe("Ada Lovelace"); // normalized from creator.name
  expect(merged.creator).toEqual({ name: "Ada Lovelace", avatar: "https://cdn.example/ada.png" });
  expect(merged.site).toEqual({ name: "SDK Site" });
  expect(merged.attachments).toEqual([{ type: "image", url: "https://cdn2.example/pic.jpg", path: "sdk/pic.jpg", bytes: 42 }]);
  expect(merged.meta).toEqual({ likes: 99, replies: [{ id: "r1", text: "kept reply" }], merged: true });
});

test("timestampUrl() hook formats clip links on youtube and custom plugins, falling back to #t=<seconds>", async () => {
  expect(youtube.timestampUrl!(new URL("https://www.youtube.com/watch?v=abc"), 90).href).toBe("https://www.youtube.com/watch?v=abc&t=90");
  expect(youtube.timestampUrl!(new URL("https://youtu.be/abc"), 45).href).toBe("https://youtu.be/abc?t=45");

  const stampedFile = join(paths.plugins, "sdkstamp.ts");
  await Bun.write(
    stampedFile,
    `export default {
      id: "sdkstamp",
      name: "Stamped",
      timestampUrl(url, seconds) {
        url.searchParams.set("start", String(seconds));
        return url;
      },
      render: () => "",
    };`,
  );
  clearPluginCache();

  const server = serve({
    access: {} as Access,
    media: {} as Deps["media"],
    index: { upsert: async () => {}, remove: async () => {} } as unknown as Deps["index"],
    sync: {} as Deps["sync"],
  }, 0);

  const createdPages: string[] = [];
  try {
    const customBm = sampleBookmark({ id: "sdkstamp:1", accountId: "sdkstamp", plugin: "sdkstamp", url: "https://media.example/v/1" });
    const defaultBm = sampleBookmark({ id: "plain:1", accountId: "plain", plugin: "plain", url: "https://plain.example/v/1" });
    store.saveBookmark(customBm);
    store.saveBookmark(defaultBm);

    const clip = (id: string) => fetch(`${server.url}/api/bookmarks/${encodeURIComponent(id)}/clips`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Quoted moment", seconds: 75.9, destination: { kind: "new", title: "Clips" } }),
    }).then((r) => r.json());

    const customRes = await clip(customBm.id);
    createdPages.push(customRes.page.id);
    expect(customRes.page.markdown).toContain("[1:15](https://media.example/v/1?start=75)");

    const defaultRes = await clip(defaultBm.id);
    createdPages.push(defaultRes.page.id);
    expect(defaultRes.page.markdown).toContain("[1:15](https://plain.example/v/1#t=75)");
  } finally {
    for (const pageId of createdPages) await fetch(`${server.url}/api/pages/${pageId}`, { method: "DELETE" });
    server.stop();
    store.deleteAccount("sdkstamp");
    store.deleteAccount("plain");
    rmSync(stampedFile, { force: true });
    clearPluginCache();
  }
});

test("createPublicContext provides lazy cached page(), fallback(), and Zod-validated json()", async () => {
  let pageReads = 0;
  const site = Bun.serve({
    port: 0,
    fetch: () => Response.json({ count: 7, name: "ok" }),
  });
  try {
    const url = new URL(`${site.url.origin}/item`);
    const ctx = createPublicContext(url, async () => {
      pageReads++;
      return { url: url.href, title: "Lazy Title", siteName: "Lazy Site", description: "Desc", image: "https://img.example/a.png" };
    });

    const data = await ctx.json(url, z.object({ count: z.number(), name: z.string() }));
    expect(data).toEqual({ count: 7, name: "ok" });
    expect(pageReads).toBe(0); // page() was not fetched until needed

    const fb = await ctx.fallback({ externalId: "custom-id" });
    await ctx.page();
    expect(pageReads).toBe(1); // cached across calls
    expect(fb).toMatchObject({
      externalId: "custom-id",
      url: url.href,
      title: "Lazy Title",
      text: "Desc",
      site: { name: "Lazy Site" },
      attachments: [{ type: "image", url: "https://img.example/a.png" }],
    });

    const normalized = normalizeItem({ externalId: "1", url: url.href, text: "", creator: { name: "Creator Name" } });
    expect(normalized.author).toBe("Creator Name");
  } finally {
    site.stop(true);
  }
});

test("validateItem and validateView flag malformed plugin output cleanly", () => {
  expect(validateItem({ externalId: "1", url: "https://example.org/1", createdAt: "2026-01-01T00:00:00.000Z", attachments: [{ type: "image", url: "https://example.org/a.png" }] })).toEqual([]);
  const itemWarnings = validateItem({ externalId: "", url: "not-a-url", createdAt: "bad-date", attachments: [{ type: "bogus", url: "nope" }] });
  expect(itemWarnings).toHaveLength(5);

  expect(validateView({ blocks: [{ kind: "title", text: "Hello" }] })).toEqual([]);
  const viewWarnings = validateView({ blocks: [{ kind: "nope" as any }, { kind: "thread", posts: [] } as any] });
  expect(viewWarnings.some((w) => w.includes("unknown block kind"))).toBe(true);
  expect(viewWarnings.some((w) => w.includes("thread block missing posts"))).toBe(true);
});
