import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { DEFAULT_MEDIA_POLICY, type Access, type Bookmark } from "../src/contracts";
import { resolveLink } from "../src/links";
import { createMedia } from "../src/media";
import { outbound } from "../src/outbound";
import { paths } from "../src/paths";
import { store } from "../src/store";

// A public address (an IP literal, so no DNS) that redirects wherever the test points it.
const PUBLIC = "http://93.184.215.14/";
const realFetch = globalThis.fetch;
const fetched: string[] = [];
let target = "";
globalThis.fetch = (async (url: string | URL) => {
  fetched.push(String(url));
  return new Response(null, { status: 302, headers: { location: target } });
}) as typeof fetch;
outbound.allowPrivate = false;
afterAll(() => {
  globalThis.fetch = realFetch;
  outbound.allowPrivate = true;
});

await Bun.write(join(paths.plugins, "web.ts"), `export { default } from "${join(import.meta.dir, "../plugins/web.ts")}";`);
store.setSetting("media", DEFAULT_MEDIA_POLICY);
store.saveAccount({ id: "ssrf", plugin: "test", profile: "ssrf", status: "idle", enabled: true });

for (const local of ["http://127.0.0.1:4747/api/health", "http://169.254.169.254/latest/meta-data/", "http://[::1]/", "http://[::ffff:127.0.0.1]/"])
  test(`a redirect to ${local} is refused for previews and media; a save keeps the link unread`, async () => {
    target = local;
    fetched.length = 0;
    await expect(resolveLink(PUBLIC, {} as Access, true)).rejects.toThrow("That address is on your local network");
    expect((await resolveLink(PUBLIC, {} as Access)).bookmark.url).toBe(PUBLIC);

    const b: Bookmark = { id: "ssrf:1", accountId: "ssrf", plugin: "test", externalId: "1", url: PUBLIC, text: "", savedAt: "2026-01-01T00:00:00Z", attachments: [{ type: "image", url: `${PUBLIC}a.png` }], meta: {}, collections: [], tags: [] };
    store.saveBookmark(b);
    await createMedia().save(b);
    expect(store.bookmark(b.id)!.attachments[0]!.path).toBeUndefined();
    expect(fetched).toEqual([PUBLIC, PUBLIC, `${PUBLIC}a.png`]); // never the local address
  });

test("a local address is refused without a redirect", async () => {
  fetched.length = 0;
  for (const url of ["http://localhost/", "http://10.0.0.1/", "http://[fe80::1]/", "http://[fd00::1]/", "http://100.64.0.1/", "http://0.0.0.0/", "http://2130706433/"])
    await expect(resolveLink(url, {} as Access, true)).rejects.toThrow("That address is on your local network");
  expect(fetched).toEqual([]);
});
