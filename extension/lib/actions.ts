import { originsOf, updateCapture, type CatalogPlugin } from "./capture";

/** Switches one platform; turning one on turns capture on too. */
const setPlugin = (p: CatalogPlugin, on: boolean) =>
  updateCapture((c) => ({ ...c, on: c.on || on, plugins: { ...c.plugins, [p.id]: { on } } }));

/**
 * Turns capture on for a platform and asks for its sites. The prompt must open inside the click, so it goes first, and
 * the setting is written before it answers: Firefox closes the popup when the prompt opens, and the platform then shows
 * "Allow …" until its site is allowed. A no that arrives switches it back off. Resolves false on a no.
 */
export function turnOn(p: CatalogPlugin) {
  const asked = browser.permissions.request({ origins: originsOf(p.matches) });
  void setPlugin(p, true);
  return asked.then((ok) => (ok || void setPlugin(p, false), ok));
}

export const turnOff = (p: CatalogPlugin) => setPlugin(p, false);

/** Firefox: user scripts are an optional permission, so one prompt is the whole setup. */
export const allowUserScripts = () => browser.permissions.request({ permissions: ["userScripts"] });
