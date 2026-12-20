import { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Plugin } from "../../src/contracts";
import { importFile, parseChromium, type Entry } from "./bookmark-file";

const text = (value: unknown) => typeof value === "string" ? value : "";

/** Safari's Bookmarks.plist, already converted to XML: bookmarks and the Reading List. */
function parseSafari(root: { Children?: unknown }): Entry[] {
  const out: Entry[] = [];
  const walk = (node: unknown, folder: string[], readingList: boolean) => {
    if (!node || typeof node !== "object") return;
    const n = node as Record<string, unknown>;
    const title = text(n.Title) || text((n.URIDictionary as Record<string, unknown> | undefined)?.title);
    const isReading = readingList || title === "com.apple.ReadingList";
    const url = text(n.URLString);
    if (n.WebBookmarkType === "WebBookmarkTypeLeaf" && url && /^https?:\/\//i.test(url))
      out.push({ url, title: text((n.URIDictionary as Record<string, unknown> | undefined)?.title) || title || url, folder, readingList: isReading || !!n.ReadingListNonSync });
    else if (Array.isArray(n.Children)) for (const child of n.Children) walk(child, title && !isReading ? [...folder, title] : folder, isReading);
  };
  for (const child of (root.Children as unknown[]) ?? []) walk(child, [], false);
  return out;
}

/** Firefox-family places.sqlite: every bookmark, with its folder path. Tags are skipped (the same link under a tag folder). */
export function parseFirefox(file: string): Entry[] {
  const db = new Database(file, { readonly: true });
  try {
    const rows = db.query<{ url: string; title: string | null; added: number; parent: number }, []>(`
      SELECT p.url, b.title, b.dateAdded AS added, b.parent
      FROM moz_bookmarks b JOIN moz_places p ON p.id = b.fk
      WHERE b.type = 1 AND p.url IS NOT NULL`).all();
    const folders = new Map<number, { parent: number; title: string }>();
    for (const f of db.query<{ id: number; parent: number; title: string | null }, []>("SELECT id, parent, title FROM moz_bookmarks WHERE type = 2").all())
      folders.set(f.id, { parent: f.parent, title: f.title ?? "" });
    const path = (id: number) => {
      const names: string[] = [];
      for (let depth = 0; depth < 64; depth++) {
        const at = folders.get(id);
        if (!at) break;
        if (at.title) names.unshift(at.title);
        id = at.parent;
      }
      return names;
    };
    // Roots are toolbar (1), menu (2), unfiled (3), mobile (4) and tags (5); the tag root repeats links.
    return rows.filter((r) => r.parent !== 5 && /^https?:\/\//i.test(r.url)).map((r) => ({ url: r.url, title: r.title || r.url, folder: path(r.parent), addedAt: r.added > 0 ? new Date(r.added / 1000).toISOString() : undefined }));
  } finally {
    db.close();
  }
}

/** Foundation reads binary and XML property lists, including Safari's date and data values. */
export function readSafari(path: string) {
  const script = 'ObjC.import("Foundation"); function run([path]) { return JSON.stringify(ObjC.deepUnwrap($.NSDictionary.dictionaryWithContentsOfFile(path))) }';
  const proc = Bun.spawnSync(["/usr/bin/osascript", "-l", "JavaScript", "-e", script, path]);
  if (!proc.success) throw new Error(proc.stderr.toString());
  return parseSafari(JSON.parse(proc.stdout.toString()));
}

export function localBookmarks(id: string, name: string, site: string, family: "chromium" | "firefox" | "safari", ...dirs: string[]): Plugin {
  function files() {
    const found = new Set<string>();
    const visit = (dir: string, depth: number) => {
      const path = join(dir, family === "safari" ? "Bookmarks.plist" : family === "firefox" ? "places.sqlite" : "Bookmarks");
      if (existsSync(path)) found.add(path);
      else if (depth && existsSync(dir)) for (const child of readdirSync(dir, { withFileTypes: true }))
        if (child.isDirectory()) visit(join(dir, child.name), depth - 1);
    };
    for (const dir of dirs) visit(join(homedir(), "Library", family === "safari" ? dir : join("Application Support", dir)), family === "safari" ? 0 : 2);
    return found;
  }
  return {
    id, name, site, importFile, browser: true,
    available: () => files().size > 0,
    feeds: () => [
      { id: "Bookmarks", name: "Bookmarks", icon: "bookmark", unordered: true },
      { id: "Reading List", name: "Reading List", icon: "clock", unordered: true },
    ],
    async *sync(_, feed) {
      for (const file of files()) {
        let entries: Entry[];
        if (family === "chromium") entries = parseChromium(JSON.parse(readFileSync(file, "utf8")));
        else if (family === "firefox") entries = parseFirefox(file);
        else entries = readSafari(file);
        // shortcut: attach Safari ReadingListArchives when a saved archive is available to verify.
        for (const { url, title, folder, addedAt, readingList } of entries)
          if (!!readingList === (feed.id === "Reading List")) yield { handoff: true, url, title, folder, savedAt: addedAt };
      }
    },
    render: (b) => ({ blocks: [{ kind: "title", text: b.title ?? b.url, url: b.url }] }), // previously imported bookmarks
  };
}
