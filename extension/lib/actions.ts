import { originsOf, sitesOf, updateCapture, type CaptureSettings, type CatalogPlugin } from "./capture";

// The browser only shows a permission prompt from inside a click, so each of these asks first, before any other await.

/** Turns capture on for a platform, asking for its sites first. Resolves false when the user says no. */
export function turnOn(p: CatalogPlugin, settings: CaptureSettings): Promise<boolean> {
  return browser.permissions.request({ origins: originsOf(sitesOf(p, settings)) }).then(async (granted) => {
    if (granted) await updateCapture((c) => ({ ...c, on: true, plugins: { ...c.plugins, [p.id]: { ...c.plugins[p.id], on: true } } }));
    return granted;
  });
}

export const turnOff = (p: CatalogPlugin) => updateCapture((c) => ({ ...c, plugins: { ...c.plugins, [p.id]: { ...c.plugins[p.id], on: false } } }));

/** Adds a self-hosted server (an origin like https://social.example) to a platform that supports instances. */
export function addInstance(p: CatalogPlugin, origin: string): Promise<boolean> {
  return browser.permissions.request({ origins: [`${origin}/*`] }).then(async (granted) => {
    if (granted)
      await updateCapture((c) => {
        const current = c.plugins[p.id] ?? { on: true };
        return { ...c, on: true, plugins: { ...c.plugins, [p.id]: { ...current, on: true, instances: [...new Set([...(current.instances ?? []), origin])] } } };
      });
    return granted;
  });
}

export const removeInstance = (p: CatalogPlugin, origin: string) =>
  updateCapture((c) => ({ ...c, plugins: { ...c.plugins, [p.id]: { on: c.plugins[p.id]?.on ?? false, instances: (c.plugins[p.id]?.instances ?? []).filter((o) => o !== origin) } } }));

/** Firefox: user scripts are an optional permission, so one prompt is the whole setup. */
export const allowUserScripts = () => browser.permissions.request({ permissions: ["userScripts"] });
