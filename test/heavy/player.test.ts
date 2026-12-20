import { test } from "bun:test";
import { createAccess } from "../../src/access";
import fixture from "../fixtures/player.html";

test("the player marks both moments, starts at the best and steps through them in time order", async () => {
  const server = Bun.serve({ port: 0, routes: { "/": fixture } });
  try {
    await createAccess().withPage("player-cues", async page => {
      await page.goto(server.url.href);
      const slider = page.getByRole("slider", { name: "Seek" });
      await slider.focus();
      const at = (time: number) => page.waitForFunction(t => document.querySelector("video")?.currentTime === t, time);
      await at(4);
      await page.locator(".media-slider-track .bg-warning").nth(1).waitFor({ state: "attached" });
      await page.keyboard.press("Shift+p");
      await at(1);
      await page.keyboard.press("Shift+n");
      await at(4);
    });
  } finally {
    await server.stop(true);
  }
}, 30_000);
