import { originsOf, updateCapture, type CatalogPlugin } from "./capture";

/** Switches one platform. */
const setPlugin = (p: CatalogPlugin, on: boolean) => updateCapture((c) => ({ ...c, plugins: { ...c.plugins, [p.id]: { on } } }));

/**
 * Turns capture on for a platform and asks for its sites. The prompt must open inside the click, so it goes first, and
 * the setting is written before it answers: Firefox closes the popup when the prompt opens, and the platform then shows
 * "Allow …" until its site is allowed. A no that arrives switches it back off. Resolves false on a no.
 */
export function turnOn(p: CatalogPlugin) {
  const asked = allowSites(p);
  void setPlugin(p, true);
  return asked.then((ok) => (ok || void setPlugin(p, false), ok));
}

export const turnOff = (p: CatalogPlugin) => setPlugin(p, false);

/** Asks for a platform's sites for one already on, leaving it on whatever the answer. Resolves false on a no. */
export const allowSites = (p: CatalogPlugin) => browser.permissions.request({ origins: originsOf(p.matches) });

/** Firefox: user scripts are an optional permission, so one prompt is the whole setup. */
export const allowUserScripts = () => browser.permissions.request({ permissions: ["userScripts"] });
