/** The Bookmarkio backend this browser saves to: on this computer by default, or another one paired with a code. */

export interface Bookmark { id: string; url: string; title?: string; tags: string[]; note?: string; collections: string[] }
export interface Facets {
  plugins: { id: string; collections: { name: string }[] }[];
  tags: { name: string; color?: string }[];
}

export const LOCAL = "http://127.0.0.1:4747";

export const address = async () => ((await browser.storage.local.get("server")).server as string | undefined) ?? LOCAL;

/** The token for the current address, if this browser has paired with it. */
export async function token(): Promise<string | undefined> {
  const { pairing } = await browser.storage.local.get("pairing");
  const p = pairing as { address: string; token: string } | undefined;
  return p && p.address === (await address()) ? p.token : undefined;
}

export const isLocal = (url: string) => /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url);

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function api<T>(path: string, init?: { method: string; body?: unknown }): Promise<T> {
  const auth = await token();
  const res = await fetch((await address()) + path, {
    method: init?.method ?? "GET",
    headers: { ...(init && { "Content-Type": "application/json" }), ...(auth && { Authorization: `Bearer ${auth}` }) },
    body: init ? JSON.stringify(init.body ?? {}) : undefined,
  });
  if (!res.ok) throw new ApiError((await res.json().catch(() => undefined))?.error ?? res.statusText, res.status);
  return res.json();
}

export const save = (url: string, input: { tags?: string[]; note?: string; collections?: string[] } = {}) =>
  api<Bookmark>("/api/bookmarks", { method: "POST", body: { url, ...input } });

/** Appends a highlight to the bookmark's note on the server, in one transaction, so a note edited elsewhere is kept. */
export const appendHighlight = (id: string, text: string) =>
  api<{ bookmark: Bookmark }>(`/api/bookmarks/${encodeURIComponent(id)}/clips`, { method: "POST", body: { text, destination: { kind: "bookmark" } } });

/** The stored bookmark for a URL, without its fragment. */
export async function lookup(url: string) {
  const u = new URL(url);
  u.hash = "";
  const [b] = await api<Bookmark[]>(`/api/bookmarks?limit=1&url=${encodeURIComponent(u.href)}`);
  return b;
}

/** Asks for the backend's origin when it is not one the manifest already reaches (a remote backend). Must run in a click. */
export async function reach(server: string) {
  if (isLocal(server)) return true;
  const origin = `${new URL(server).origin}/*`;
  return (await browser.permissions.contains({ origins: [origin] })) || browser.permissions.request({ origins: [origin] });
}

/**
 * Pairs this browser with the backend. Without a code it only works for the store build on the same computer;
 * anything else (Firefox, Edge, a backend on another computer) gives the 6-digit code from Bookmarkio's settings.
 */
export async function pair(name: string, code?: string) {
  const server = await address();
  const res = await fetch(server + "/api/capture/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, code }),
  });
  if (!res.ok) throw new ApiError((await res.json().catch(() => undefined))?.error ?? res.statusText, res.status);
  const { token } = (await res.json()) as { token: string };
  await browser.storage.local.set({ pairing: { address: server, token } });
  return token;
}
