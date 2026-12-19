/** Which browser this is, so setup shows the steps that match what the user sees. */

export const BROWSERS = {
  chrome: { name: "Chrome", scheme: "chrome" },
  edge: { name: "Edge", scheme: "edge" },
  brave: { name: "Brave", scheme: "brave" },
  opera: { name: "Opera", scheme: "opera" },
  vivaldi: { name: "Vivaldi", scheme: "vivaldi" },
  arc: { name: "Arc", scheme: "arc" },
  helium: { name: "Helium", scheme: "chrome" },
  chromium: { name: "Chromium", scheme: "chrome" },
  firefox: { name: "Firefox", scheme: undefined },
} as const;

export type BrowserId = keyof typeof BROWSERS;

/** Chromium's major version, from the user agent. */
export const chromeVersion = () => Number(navigator.userAgent.match(/Chrome\/(\d+)/)?.[1]) || undefined;

/** The best guess from what the browser says about itself; the setup page lets the user pick another. */
export function detectBrowser(): BrowserId {
  const ua = navigator.userAgent;
  if (import.meta.env.FIREFOX || /Firefox\//.test(ua)) return "firefox";
  const brands = ((navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } }).userAgentData?.brands ?? []).map((b) => b.brand.toLowerCase());
  const has = (name: string) => brands.some((b) => b.includes(name));
  if (/Edg\//.test(ua) || has("edge")) return "edge";
  if (/OPR\//.test(ua) || has("opera")) return "opera";
  if ("brave" in navigator) return "brave";
  if (/Vivaldi/.test(ua) || has("vivaldi")) return "vivaldi";
  if (has("helium")) return "helium";
  // Arc names itself only through a stylesheet variable on its pages (the service worker has no document).
  if (has("arc") || (typeof document !== "undefined" && getComputedStyle(document.documentElement).getPropertyValue("--arc-palette-title"))) return "arc";
  if (has("google chrome")) return "chrome";
  return "chromium";
}

/** Opens this extension's details page, where the switch is. Falls back to chrome://, which most forks alias. */
export async function openExtensionDetails(id: BrowserId) {
  for (const scheme of new Set([BROWSERS[id].scheme, "chrome"])) {
    if (!scheme) continue;
    try {
      await browser.tabs.create({ url: `${scheme}://extensions/?id=${browser.runtime.id}` });
      return;
    } catch {
      /* this browser does not take that scheme; try the next */
    }
  }
}
