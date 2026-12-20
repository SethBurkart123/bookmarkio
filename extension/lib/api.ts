/** The Bookmarkio backend this browser saves to: on this computer by default, or another one paired with a code. */

export interface Bookmark { id: string; url: string; tags: string[]; note?: string; collections: string[] }
export interface Facets {
  plugins: { id: string; collections: { name: string }[] }[];
  tags: { name: string; color?: string }[];
}

export const LOCAL = "http://127.0.0.1:4747";

export const address = async () => ((await browser.storage.local.get("server")).server as string | undefined) ?? LOCAL;

/** The current address and its token, read together so a request never carries one backend's token to another. */
async function target(base?: string) {
  const { server = LOCAL, pairing } = (await browser.storage.local.get(["server", "pairing"])) as { server?: string; pairing?: { address: string; token: string } };
  const to = base ?? server;
  return { server: to, token: pairing?.address === to ? pairing.token : undefined };
}

/** The token for the current address, if this browser has paired with it. */
export const token = async () => (await target()).token;

export const isLocal = (url: string) => /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url);

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** A request to the backend with this browser's token; throws the backend's own error message on failure. */
export async function request(path: string, init?: { method: string; body?: unknown }, base?: string) {
  const { server, token: auth } = await target(base);
  const res = await fetch(server + path, {
    method: init?.method ?? "GET",
    headers: { ...(init && { "Content-Type": "application/json" }), ...(auth && { Authorization: `Bearer ${auth}` }) },
    body: init ? JSON.stringify(init.body ?? {}) : undefined,
  });
  if (!res.ok) throw new ApiError((await res.json().catch(() => undefined))?.error ?? res.statusText, res.status);
  return res;
}

export const api = async <T,>(path: string, init?: { method: string; body?: unknown }, base?: string): Promise<T> =>
  (await request(path, init, base)).json();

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
export const reach = async (server: string) =>
  isLocal(server) || browser.permissions.request({ origins: [`${new URL(server).origin}/*`] });

/**
 * Pairs this browser with the backend. Without a code it only works for the store build on the same computer;
 * anything else (Firefox, Edge, a backend on another computer) gives the 6-digit code from Bookmarkio's settings.
 */
export async function pair(name: string, code?: string) {
  // One address for the request and the token it brings back, even if the address changes meanwhile.
  const server = await address();
  const { token } = await (await request("/api/capture/pair", { method: "POST", body: { name, code } }, server)).json();
  await browser.storage.local.set({ pairing: { address: server, token } });
}

/** A typed address; without a scheme, http:// for this computer and https:// for any other. */
export const parseUrl = (value: string) => {
  const v = value.trim();
  // "host:port" parses as a URL whose scheme is the host, so only an explicit "scheme://" counts as one. This computer
  // is reached over http; anything else defaults to https.
  if (/^[a-z][\w+.-]*:\/\//i.test(v)) return URL.parse(v);
  return URL.parse(`${/^(localhost|127\.0\.0\.1)(:|\/|$)/i.test(v) ? "http" : "https"}://${v}`);
};
