import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Access, Bookmark, Item } from "../contracts";
import { checkPublic } from "../outbound";
import { paths } from "../paths";
import { store } from "../store";
import { accountDir } from "./index";

export async function capturePreview(access: Access, b: Bookmark): Promise<Partial<Item> | undefined> {
  const deadline = Date.now() + 8000;
  const remaining = () => Math.max(1, deadline - Date.now());
  const meta = { screenshotPending: undefined };
  try {
    await checkPublic(new URL(b.url));
    const jpeg = await access.withPage(undefined, async page => {
      const context = page.context();
      await context.routeWebSocket("**/*", socket => socket.close());
      // Check every resource; browser-followed redirects can bypass Playwright routing.
      await context.route("**/*", async route => {
        try {
          if (route.request().method() !== "GET") return await route.abort();
          await checkPublic(new URL(route.request().url()));
          const response = await route.fetch({ maxRedirects: 0, timeout: remaining() });
          if (response.status() >= 300 && response.status() < 400) return await route.abort();
          await route.fulfill({ response });
        } catch {
          await route.abort().catch(() => {});
        }
      });
      const response = await page.goto(b.url, { timeout: remaining() });
      if (!response?.ok() || !response.headers()["content-type"]?.includes("html")) throw new Error("no HTML");
      await page.waitForTimeout(Math.min(300, remaining()));
      return page.screenshot({ type: "jpeg", quality: 78, timeout: remaining() });
    }, { separateTab: true });
    const now = store.bookmark(b.id);
    if (!now || now.savedAt !== b.savedAt || now.url !== b.url || now.attachments.some(a => a.type === "image")) return;
    const dir = accountDir(now.accountId);
    const name = `${crypto.randomUUID()}.jpg`;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), jpeg);
    const path = `${now.accountId}/${name}`;
    return { attachments: [...now.attachments, { type: "image", url: `/media/${path}`, path, bytes: jpeg.length }], meta };
  } catch (e) {
    console.warn(`preview ${b.id}: ${e}`);
    return { meta };
  }
}

/** A file's first page or frame, drawn by QuickLook beside it as files/<sha>.<ext>.png; meta.preview is its [width, height], or false when nothing drew it. */
export async function quickLook(b: Bookmark): Promise<Partial<Item> | undefined> {
  // shortcut: macOS only (qlmanage); elsewhere a file keeps its tile, unmarked so a Mac still draws it; add a renderer if other platforms need previews.
  if (process.platform !== "darwin") return;
  const source = b.attachments[0]!.path!;
  const file = join(paths.media, source);
  await Bun.spawn(["qlmanage", "-t", "-s", "1200", "-o", dirname(file), file], { stdout: "ignore", stderr: "ignore", timeout: 10_000, killSignal: "SIGKILL" }).exited.catch(() => {});
  const png = Bun.file(`${file}.png`); // a type without a generator draws nothing, and qlmanage then never exits
  if (!(await png.exists())) return { meta: { preview: false } };
  const head = new DataView(await png.slice(16, 24).arrayBuffer());
  const path = `${source}.png`;
  return { attachments: [...b.attachments, { type: "image", url: `/media/${path}`, path, bytes: png.size }], meta: { preview: [head.getUint32(0), head.getUint32(4)] } };
}
