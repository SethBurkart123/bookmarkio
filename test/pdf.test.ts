import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MEDIA_POLICY, type Bookmark } from "../src/contracts";

test("saved PDF links and uploads become searchable, while scans and locked PDFs stay available", async () => {
  const home = await mkdtemp(join(tmpdir(), "bookmarkest-pdf-"));
  const fixture = (name: string) => Bun.file(join(import.meta.dir, "fixtures", name));
  const site = Bun.serve({ port: 0, fetch: () => new Response(fixture("document.pdf"), { headers: { "Content-Type": "application/pdf" } }) });
  const server = Bun.spawn([process.execPath, "-e", 'import { outbound } from "./src/outbound"; outbound.allowPrivate = true; await import("./src/main");'], {
    env: { ...process.env, BOOKMARKEST_HOME: home, BOOKMARKEST_PLUGINS: join(import.meta.dir, "../plugins"), BOOKMARKEST_PORT: "0" },
    stdout: "pipe", stderr: "inherit",
  });
  try {
    const output = await server.stdout.getReader().read();
    const url = new TextDecoder().decode(output.value).match(/http:\/\/[^\s]+/)![0];
    const api = (path: string, options?: RequestInit) => fetch(new URL(path, url), options);
    const form = new FormData();
    for (const name of ["document.pdf", "scan.pdf", "locked.pdf"]) form.append("file", fixture(name), name);
    const uploads: Bookmark[] = await (await api("/api/files", { method: "POST", body: form })).json();
    await api("/api/media/policy", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...DEFAULT_MEDIA_POLICY, other: true }) });
    const remote: Bookmark = await (await api("/api/bookmarks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: new URL("download.php", site.url).href }) })).json();
    for (const [i, status] of (["searchable", "no-text", "unavailable", "searchable"] as const).entries()) {
      const b = [...uploads, remote][i]!;
      let detail: Bookmark;
      const deadline = Date.now() + 8000;
      do {
        detail = await (await api("/api/bookmarks/" + encodeURIComponent(b.id))).json();
        if (detail.pdf) break;
        await Bun.sleep(60);
      } while (Date.now() < deadline);
      expect(detail.pdf?.status).toBe(status);
      expect(await (await api("/media/" + detail.attachments[0]!.path)).bytes()).toEqual(await fixture(b === remote ? "document.pdf" : b.title!).bytes());
    }
    const results: Bookmark[] = await (await api("/api/bookmarks?q=nyctographic")).json();
    expect(results.map(b => b.id).sort()).toEqual([uploads[0]!.id, remote.id].sort());
  } finally {
    server.kill();
    await server.exited;
    site.stop(true);
    await rm(home, { recursive: true, force: true });
  }
}, 20_000);
