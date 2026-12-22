// Writes the desktop's platform logos (ui/logos.ts) into the app's asset catalog as SVGs, one per host, so the app draws
// the same marks. Run it again after ui/logos.ts changes:  bun ios/scripts/logos.ts
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { LOGOS } from "../../ui/logos.ts";

const folder = resolve(import.meta.dir, "../Bookmarkio/Assets.xcassets/Logos");
rmSync(folder, { recursive: true, force: true });
mkdirSync(folder);
writeFileSync(`${folder}/Contents.json`, JSON.stringify({ info: { author: "xcode", version: 1 } }, null, 2));
for (const [host, { color, path }] of Object.entries(LOGOS)) {
  const set = `${folder}/logo ${host}.imageset`;
  mkdirSync(set);
  // A currentColor mark (X, GitHub) is a template, drawn in the text's colour; the rest keep their brand colour.
  const template = color === "currentColor";
  writeFileSync(`${set}/logo.svg`, `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="${template ? "#000" : color}" d="${path}"/></svg>\n`);
  const properties = { "preserves-vector-representation": true, "template-rendering-intent": template ? "template" : "original" };
  writeFileSync(`${set}/Contents.json`, JSON.stringify({ images: [{ filename: "logo.svg", idiom: "universal" }], info: { author: "xcode", version: 1 }, properties }, null, 2));
}
console.log(`${Object.keys(LOGOS).length} logos written to ${folder}`);
