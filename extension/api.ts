export interface Bookmark { id: string; url: string; tags: string[]; note?: string; collections: string[] }
export interface Facets {
  plugins: { id: string; collections: { name: string }[] }[];
  tags: { name: string; color?: string }[];
}

export const address = async () => ((await browser.storage.local.get("server")).server as string | undefined) ?? "http://127.0.0.1:4747";

export async function api<T>(path: string, init?: { method: string; body: unknown }): Promise<T> {
  const res = await fetch((await address()) + path, init && { method: init.method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) });
  if (!res.ok) throw new Error((await res.json().catch(() => undefined))?.error ?? res.statusText);
  return res.json();
}

export const save = (url: string, input: { tags?: string[]; note?: string; collections?: string[] } = {}) =>
  api<Bookmark>("/api/bookmarks", { method: "POST", body: { url, ...input } });
