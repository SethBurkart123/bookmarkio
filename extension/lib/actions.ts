import { originsOf, sitesOf, updateCapture, type CaptureSettings, type CatalogPlugin } from "./capture";

type PluginSettings = CaptureSettings["plugins"][string];

/** Changes one platform's settings; turning a platform on turns capture on too. */
const setPlugin = (p: CatalogPlugin, change: (s: PluginSettings) => Partial<PluginSettings>) =>
  updateCapture((c) => {
    const next = { on: false, ...c.plugins[p.id], ...change(c.plugins[p.id] ?? { on: false }) };
    return { ...c, on: c.on || next.on, plugins: { ...c.plugins, [p.id]: next } };
  });

// The browser only shows a permission prompt from inside a click, so each of these asks first, before any other await.

/** Turns capture on for a platform, asking for its sites first. Resolves false when the user says no. */
export const turnOn = (p: CatalogPlugin, settings: CaptureSettings) =>
  browser.permissions.request({ origins: originsOf(sitesOf(p, settings)) }).then(async (granted) => {
    if (granted) await setPlugin(p, () => ({ on: true }));
    return granted;
  });

export const turnOff = (p: CatalogPlugin) => setPlugin(p, () => ({ on: false }));

/** Adds a self-hosted server (an origin like https://social.example) to a platform that supports instances. */
export const addInstance = (p: CatalogPlugin, origin: string) =>
  browser.permissions.request({ origins: [`${origin}/*`] }).then(async (granted) => {
    if (granted) await setPlugin(p, (s) => ({ on: true, instances: [...new Set([...(s.instances ?? []), origin])] }));
    return granted;
  });

export const removeInstance = (p: CatalogPlugin, origin: string) => setPlugin(p, (s) => ({ instances: (s.instances ?? []).filter((o) => o !== origin) }));

/** Firefox: user scripts are an optional permission, so one prompt is the whole setup. */
export const allowUserScripts = () => browser.permissions.request({ permissions: ["userScripts"] });
