import { createReadStream } from "node:fs";
import { copyFile, link, mkdir, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import type { Page } from "../contracts";
import { paths } from "../paths";
import { db, store } from "../store";

// Stage only files referenced by this snapshot. Account profiles and server credentials live outside it.
export async function exportLibrary() {
  const library = db.transaction(() => ({
    version: 1,
    bookmarks: store.bookmarks(),
    views: db.query("SELECT id,name,query FROM smart_views ORDER BY id").all(),
    collections: db.query("SELECT id,name FROM custom_collections ORDER BY id").all(),
    memberships: db.query<{bookmark:string;account:string;plugin:string;collection:string;folder:string}, []>(
      "SELECT * FROM memberships ORDER BY bookmark,account,collection,folder"
    ).all().map(row => ({ ...row, folder: row.folder ? JSON.parse(row.folder) : [] })),
    tags: { ...Object.fromEntries(store.facets().tags.map(({ name }) => [name, {}])), ...store.setting("tags", {}) },
    pages: db.query<{doc:string}, []>("SELECT doc FROM pages ORDER BY id").all().map(({doc}): Page => JSON.parse(doc)),
  }))();
  const temp = await mkdtemp(join(tmpdir(), "bookmarkio-export-"));
  const root = join(temp, "library");
  const archive = join(temp, "bookmarkio.tar.gz");
  const cleanup = () => rm(temp, { recursive: true, force: true });
  try {
    await mkdir(join(root, "notes"), { recursive: true });
    await writeFile(join(root, "library.json"), JSON.stringify(library));
    for (const page of library.pages) {
      if (page.kind !== "folder") await writeFile(join(root, "notes", encodeURIComponent(page.id) + ".md"), page.markdown);
    }
    const files = new Set(library.bookmarks.flatMap(b => b.attachments.flatMap(a => a.path ? [a.path] : [])));
    for (const file of files) {
      const source = resolve(paths.media, file);
      if (!source.startsWith(resolve(paths.media) + sep) || file.split(/[\\/]/).includes("..")) throw new Error("Invalid saved media path");
      try {
        if (await realpath(source) !== join(await realpath(paths.media), file)) throw new Error("Invalid saved media path");
        const destination = join(root, "media", file);
        await mkdir(dirname(destination), { recursive: true });
        await link(source, destination).catch(error => {
          if (error.code !== "EXDEV") throw error;
          return copyFile(source, destination);
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT" || file.startsWith("files/")) throw error;
        // Evicted cache entries retain their original URL in the manifest.
      }
    }
    const tar = Bun.spawn(["tar", "-czf", archive, "-C", root, "."], {stderr:"pipe"});
    if (await tar.exited) throw new Error("Could not create library archive");
    const size = (await stat(archive)).size;
    const stream = createReadStream(archive);
    stream.once("close", () => { void cleanup(); });
    return new Response(Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>, { headers: {
      "content-type": "application/gzip", "content-length": String(size),
      "content-disposition": 'attachment; filename="bookmarkio-library.tar.gz"', "cache-control": "no-store",
    } });
  } catch (error) {
    await cleanup();
    throw error;
  }
}
