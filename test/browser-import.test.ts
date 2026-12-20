import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Bookmark } from "../src/contracts";
import { importFile, parseChromium, parseNetscape } from "../plugins/shared/bookmark-file";
import { parseFirefox, readSafari } from "../plugins/shared/local-bookmarks";
import web from "../plugins/web";
import x from "../plugins/x";
import { fileHandoff } from "../src/links";
import { removeOrphanMedia } from "../src/media";
import { paths } from "../src/paths";
import { store } from "../src/store";

test("Chromium: nested folders, dates and the reading list", () => {
  const entries = parseChromium({
    roots: {
      bookmark_bar: {
        name: "Bookmarks Bar",
        type: "folder",
        children: [
          { type: "url", name: "Example", url: "https://example.com/a", date_added: "13300000000000000" },
          {
            type: "folder",
            name: "Dev",
            children: [{ type: "url", name: "Bun", url: "https://bun.sh", date_added: "13300000000000000" }],
          },
          { type: "url", name: "Local", url: "chrome://settings" },
        ],
      },
      other: { name: "Other Bookmarks", type: "folder", children: [] },
      reading_list: { name: "Reading List", type: "folder", children: [{ type: "url", name: "Later", url: "https://example.com/later" }] },
    },
  });
  expect(entries.map((e) => [e.url, e.folder, e.readingList])).toEqual([
    ["https://example.com/a", ["Bookmarks Bar"], false],
    ["https://bun.sh", ["Bookmarks Bar", "Dev"], false],
    ["https://example.com/later", ["Reading List"], true],
  ]);
  expect(entries[0]!.addedAt).toBe(new Date(Date.UTC(1601, 0, 1) + 13_300_000_000_000).toISOString());
});

test("Netscape HTML: folders by depth, entities and dates", () => {
  const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3>Bar</H3>
  <DL><p>
    <DT><A HREF="https://example.com/?a=1&amp;b=2" ADD_DATE="1700000000">A &amp; B</A>
    <DT><H3>Nested</H3>
    <DL><p>
      <DT><A HREF="https://bun.sh">Bun</A>
    </DL><p>
  </DL><p>
  <DT><A HREF="javascript:alert(1)">Nope</A>
</DL><p>`;
  const entries = parseNetscape(html);
  expect(entries.map((e) => [e.url, e.title, e.folder])).toEqual([
    ["https://example.com/?a=1&b=2", "A & B", ["Bar"]],
    ["https://bun.sh", "Bun", ["Bar", "Nested"]],
  ]);
  expect(entries[0]!.addedAt).toBe(new Date(1_700_000_000 * 1000).toISOString());
});

const imported = async (name: string, contents: string) => Array.fromAsync(importFile(name, new File([contents], name)));

test("Pinboard JSON: tags, notes and dates", async () => {
  const json = JSON.stringify([
    { href: "https://bun.sh/blog", description: "Bun blog", extended: "read later", time: "2024-03-01T10:00:00Z", tags: "js runtime", toread: "yes" },
    { href: "ftp://example.com/file", description: "Nope" },
    { href: "https://exa mple.com", description: "Broken" },
  ]);
  expect(await imported("pinboard_export.json", json)).toEqual([
    { handoff: true, url: "https://bun.sh/blog", title: "Bun blog", note: "read later", savedAt: "2024-03-01T10:00:00.000Z", tags: ["js", "runtime"], folder: ["Unread"] },
  ]);
});

test("Instapaper CSV: folder, highlight and date", async () => {
  const csv = 'URL,Title,Selection,Folder,Timestamp\nhttps://example.com/a,"A, quoted",,Unread,1700000000\nhttps://example.com/b,B,a highlight,Archive,\n';
  expect(await imported("instapaper-export.csv", csv)).toEqual([
    { handoff: true, url: "https://example.com/a", title: "A, quoted", note: undefined, folder: ["Unread"], savedAt: new Date(1_700_000_000_000).toISOString() },
    { handoff: true, url: "https://example.com/b", title: "B", note: "a highlight", folder: ["Archive"], savedAt: undefined },
  ]);
});

test("HTML export keeps tags and dates", async () => {
  const html = '<DL><p><DT><A HREF="https://bun.sh" ADD_DATE="1700000000" TAGS="js,tools">Bun</A></DL>';
  expect(await imported("pinboard.html", html)).toEqual([
    { handoff: true, url: "https://bun.sh", title: "Bun", folder: [], savedAt: new Date(1_700_000_000_000).toISOString(), tags: ["js", "tools"] },
  ]);
});

test.skipIf(process.platform !== "darwin")("Safari plist: bookmarks and the reading list", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>Children</key><array>
  <dict><key>Title</key><string>BookmarksBar</string><key>WebBookmarkType</key><string>WebBookmarkTypeList</string><key>Children</key><array>
    <dict><key>Title</key><string>Example</string><key>URLString</key><string>https://example.com</string><key>WebBookmarkType</key><string>WebBookmarkTypeLeaf</string></dict>
    <dict><key>Title</key><string>Folder</string><key>WebBookmarkType</key><string>WebBookmarkTypeList</string><key>Children</key><array>
      <dict><key>URLString</key><string>https://bun.sh</string><key>URIDictionary</key><dict><key>title</key><string>Bun</string></dict><key>WebBookmarkType</key><string>WebBookmarkTypeLeaf</string></dict>
    </array></dict>
  </array></dict>
  <dict><key>Title</key><string>com.apple.ReadingList</string><key>WebBookmarkType</key><string>WebBookmarkTypeList</string><key>Children</key><array>
    <dict><key>URLString</key><string>https://example.com/later</string><key>URIDictionary</key><dict><key>title</key><string>Later</string></dict><key>ReadingListNonSync</key><dict/><key>WebBookmarkType</key><string>WebBookmarkTypeLeaf</string></dict>
  </array></dict>
</array></dict></plist>`;
  const path = join(mkdtempSync(join(tmpdir(), "safari-")), "Bookmarks.plist");
  writeFileSync(path, xml);
  const entries = readSafari(path);
  expect(entries.map((e) => [e.url, e.title, e.readingList])).toEqual([
    ["https://example.com", "Example", false],
    ["https://bun.sh", "Bun", false],
    ["https://example.com/later", "Later", true],
  ]);
});

test("Firefox: places.sqlite bookmarks with folder paths, tags skipped", () => {
  const file = join(mkdtempSync(join(tmpdir(), "places-")), "places.sqlite");
  const db = new Database(file, { create: true });
  db.run("CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT)");
  db.run("CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, title TEXT, dateAdded INTEGER)");
  db.run("INSERT INTO moz_places VALUES (1, 'https://example.com'), (2, 'https://tagged.example')");
  db.run("INSERT INTO moz_bookmarks VALUES (1, 2, NULL, 0, '', 0), (2, 2, NULL, 1, 'Toolbar', 0), (3, 2, NULL, 2, 'Dev', 0), (10, 1, 1, 3, 'Example', 1700000000000000), (11, 1, 2, 5, 'Tagged', 1700000000000000), (5, 2, NULL, 1, 'Tags', 0)");
  db.close();
  const entries = parseFirefox(file);
  expect(entries).toEqual([{ url: "https://example.com", title: "Example", folder: ["Toolbar", "Dev"], addedAt: new Date(1_700_000_000_000).toISOString() }]);
});

test("two sources share one claimed post and its media until the last source is removed", async () => {
  const item = { handoff: true, url: "https://x.com/example/status/123", folder: ["Dev"] } as const;
  const post: Bookmark = { id: "x-2:123", accountId: "x-2", plugin: "x", externalId: "123", url: item.url,
    text: "from sync", savedAt: "2025-01-02", attachments: [{ type: "image", url: item.url, path: "x-2/post.jpg" }],
    collections: ["Handoff likes"], tags: ["keep"], meta: {} };
  store.saveBookmark(post);
  const photo = Bun.file(join(paths.media, "x-2/post.jpg"));
  await Bun.write(photo, "fixture");
  const source = { id: "brave", plugin: "brave" };
  for (let i = 0; i < 2; i++)
    await fileHandoff({ ...item, folder: [...item.folder] }, source, "Handoff bookmarks", [web, x]);
  expect(store.bookmarks({ scope: ["brave/Handoff bookmarks", "x/Handoff likes"] })).toEqual([post]);
  expect(store.count({ scope: ["brave/Handoff likes"] })).toBe(0);
  expect(store.memberships(post.id)).toContainEqual({ account: "brave", plugin: "brave", collection: "Handoff bookmarks", folder: ["Dev"] });
  await removeOrphanMedia("x-2", store.deleteAccount("x-2"));
  expect(store.count({ scope: ["x/Handoff likes"] })).toBe(0);
  expect(store.count({ scope: ["brave/Handoff bookmarks"] })).toBe(1);
  expect(existsSync(photo.name!)).toBe(true);
  await removeOrphanMedia("brave", store.deleteAccount("brave"));
  expect(store.has(post.id)).toBe(false);
  expect(existsSync(photo.name!)).toBe(false);
});

test("opening a legacy library preserves sidebar, account and collection counts across restarts", () => {
  const home = mkdtempSync(join(tmpdir(), "legacy-"));
  const old = new Database(join(home, "bookmarkest.db"), { create: true });
  old.run("CREATE TABLE bookmarks (id TEXT PRIMARY KEY, account_id TEXT, plugin TEXT, saved_at TEXT, doc TEXT)");
  for (const [id, account, plugin, collections] of [
    ["1", "x", "x", ["Likes", "Bookmarks"]], ["2", "x-2", "x", ["Likes"]], ["3", "web", "web", []],
  ] as const) old.query("INSERT INTO bookmarks VALUES (?, ?, ?, '', ?)").run(id, account, plugin, JSON.stringify({ collections }));
  const before = [
    ...old.query<{ n: number }, []>("SELECT count(*) n FROM bookmarks UNION ALL SELECT count(*) FROM bookmarks WHERE plugin='x' UNION ALL SELECT count(*) FROM bookmarks WHERE account_id='x-2'").all(),
    ...old.query<{ n: number }, []>("SELECT count(*) n FROM bookmarks, json_each(doc, '$.collections') WHERE value='Likes'").all(),
  ].map(row => row.n);
  old.close();
  for (let i = 0; i < 2; i++) {
    const proc = Bun.spawnSync([process.execPath, "-e", `import {store} from "./src/store";
      console.log(JSON.stringify([store.count(), store.facets().plugins.find(p=>p.id==="x").count, store.count({accountId:"x-2"}), store.count({scope:["x/Likes"]})]))`],
      { env: { ...process.env, BOOKMARKEST_HOME: home } });
    expect(proc.stderr.toString()).toBe("");
    expect(JSON.parse(proc.stdout.toString())).toEqual(before);
  }
});
