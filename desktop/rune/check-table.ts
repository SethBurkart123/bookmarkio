// bun desktop/rune/check-table.ts http://localhost:4817 (a populated, idle fixture)
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { $ } from "bun";

const address = new URL(process.argv[2] ?? "http://127.0.0.1:4747");
address.search = "view=table";
const dir = await mkdtemp(join(tmpdir(), "bookmarkio-table-"));
console.log("Captures:", dir);
await $`cargo build --locked --manifest-path desktop/rune/Cargo.toml`.quiet();
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [640, 768, 1024, 1280]) {
    const base = join(dir, String(width));
    const page = await browser.newPage({ viewport: { width, height: 800 }, colorScheme: "dark" });
    await page.goto(address.href);
    const rows = page.locator("tbody tr[data-row-id]");
    await rows.first().waitFor();
    await page.evaluate(async () => {
      document.documentElement.setAttribute("data-desktop", "");
      await document.fonts.ready;
    });
    await page.waitForFunction(() => !!document.querySelector("tbody tr[data-row-id] td:nth-child(2)")?.textContent?.trim());
    const web = await rows.evaluateAll(elements => elements.flatMap(el => {
      const { x, y, width, height, bottom } = el.getBoundingClientRect();
      return bottom <= innerHeight ? [{ id: el.getAttribute("data-row-id")!, rect: [x, y, width, height] }] : [];
    }));
    await page.evaluate(() => Promise.race([
      Promise.allSettled([...document.images].map(image => image.decode())),
      new Promise(resolve => setTimeout(resolve, 2000)),
    ]));
    await page.screenshot({ path: base + "-web.png", animations: "disabled" });
    await page.close();
    await $`desktop/rune/target/debug/bookmarkio-native --realtime --size ${width + "x800"} --scale 1 --at 2 --snap ${base + "-rune.png"} --tree ${base + ".json"}`
      .env({ ...process.env, RUNE_PREFS_DIR: join(dir, "prefs"), BOOKMARKIO_URL: address.href }).quiet();
    const { elements } = await Bun.file(base + ".json").json();
    assert.ok(web.length, "Expected at least one visible bookmark");
    for (const { id, rect } of web) {
      assert.deepEqual(elements.find((el: { key?: string }) => el.key === id)?.rect, rect, `${width}px bookmark ${id}`);
    }
    console.log(`${width}px: ${web.length} visible bookmark rows matched exactly`);
  }
} finally {
  await browser.close();
}
