/** Which browser this is, so setup shows the steps that match what the user sees. */

export type BrowserId = "chrome" | "edge" | "brave" | "opera" | "vivaldi" | "arc" | "helium" | "chromium" | "firefox";

export interface BrowserInfo {
  id: BrowserId;
  name: string;
  /** Chromium major version, when it is a Chromium browser. */
  version?: number;
  /** The internal page that lists extensions, e.g. edge://extensions. */
  extensionsPage?: string;
}

export const BROWSERS: Record<BrowserId, { name: string; scheme?: string }> = {
  chrome: { name: "Chrome", scheme: "chrome" },
  edge: { name: "Edge", scheme: "edge" },
  brave: { name: "Brave", scheme: "brave" },
  opera: { name: "Opera", scheme: "opera" },
  vivaldi: { name: "Vivaldi", scheme: "vivaldi" },
  arc: { name: "Arc", scheme: "arc" },
  helium: { name: "Helium", scheme: "chrome" },
  chromium: { name: "your browser", scheme: "chrome" },
  firefox: { name: "Firefox" },
};

type UAData = { brands?: { brand: string; version: string }[] };

/** The best guess from what the browser says about itself; the user can pick another on the setup page. */
export async function detectBrowser(): Promise<BrowserInfo> {
  const ua = navigator.userAgent;
  if (import.meta.env.FIREFOX || /Firefox\//.test(ua)) return { id: "firefox", name: "Firefox" };
  const brands = ((navigator as Navigator & { userAgentData?: UAData }).userAgentData?.brands ?? []).map((b) => b.brand);
  const version = Number(ua.match(/Chrome\/(\d+)/)?.[1]) || undefined;
  const has = (name: string) => brands.some((b) => b.toLowerCase().includes(name));
  let id: BrowserId = "chromium";
  if (/Edg\//.test(ua) || has("edge")) id = "edge";
  else if (/OPR\//.test(ua) || has("opera")) id = "opera";
  else if ((navigator as Navigator & { brave?: { isBrave?: () => Promise<boolean> } }).brave) id = "brave";
  else if (/Vivaldi/.test(ua) || has("vivaldi")) id = "vivaldi";
  else if (has("helium")) id = "helium";
  else if (has("arc") || getComputedStyle(document.documentElement).getPropertyValue("--arc-palette-title")) id = "arc";
  else if (has("google chrome")) id = "chrome";
  return withPage({ id, name: BROWSERS[id].name, version });
}

export const withPage = (info: BrowserInfo): BrowserInfo => {
  const scheme = BROWSERS[info.id].scheme;
  return { ...info, name: BROWSERS[info.id].name, extensionsPage: scheme && `${scheme}://extensions` };
};

/** Chrome 138 moved user scripts behind a per-extension "Allow user scripts" switch; before that it was Developer mode. */
export const usesAllowSwitch = (info: BrowserInfo) => info.id !== "firefox" && (info.version === undefined || info.version >= 138);

/** Opens this extension's details page, where the switch is. Falls back to chrome:// for browsers that alias it. */
export async function openExtensionDetails(info: BrowserInfo) {
  const id = browser.runtime.id;
  for (const page of [info.extensionsPage, "chrome://extensions"]) {
    if (!page) continue;
    try {
      await browser.tabs.create({ url: `${page}/?id=${id}` });
      return true;
    } catch {
      /* this browser does not take that scheme; try the next */
    }
  }
  return false;
}
