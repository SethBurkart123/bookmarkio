import { useSyncExternalStore } from "react";
import type { BookmarkSort } from "../src/contracts.ts";
import type { Sort } from "./feed.tsx";
import type { Single } from "./filters.tsx";
import type { View } from "./topbar.tsx";

/** What the address carries, so a reload restores the screen and Back/Forward step through it. */
export type Nav = { filters: Single[]; q: string; sort: Sort; post?: string; page?: string; view?: View; settings?: string };

/** Filters that are their value alone, as the API takes them. */
const PLAIN = ["authorHas", "posted", "saved", "media", "status"] as const;

/** `?scope=x%2FLikes&notTag=cat&author=x%2Fjack&posted=2026-01-01..&q=rust&post=<id>&page=<id>&view=grid&sort=title&dir=asc&settings=` */
export function parse(search: string): Nav {
  const nav: Nav = { filters: [], q: "", sort: {} };
  for (const [key, value] of new URLSearchParams(search)) {
    if (key === "page" && value === "rediscover") continue; // a retired page: old links open the library
    const slash = value.indexOf("/");
    const [plugin, rest] = slash < 0 ? [value] : [value.slice(0, slash), value.slice(slash + 1)];
    const not = key.startsWith("not") ? { not: true } : {};
    if (key === "scope" || key === "notScope") nav.filters.push({ plugin, ...(rest && { collection: rest }), ...not });
    else if (key === "author") nav.filters.push({ plugin, author: rest });
    else if (key === "tag" || key === "notTag") nav.filters.push({ tag: value, ...not });
    else if (PLAIN.some((k) => k === key)) nav.filters.push({ [key]: value });
    else if (key === "sort") nav.sort.sort = value as BookmarkSort;
    else if (key === "dir") nav.sort.dir = value === "asc" ? "asc" : "desc";
    else if (key === "view") nav.view = value === "table" || value === "grid" ? value : "feed";
    else if (key === "q" || key === "post" || key === "page" || key === "settings") nav[key] = value;
  }
  return nav;
}

export function serialize(nav: Nav): string {
  const params = new URLSearchParams();
  for (const f of nav.filters) {
    if (f.author) params.append("author", `${f.plugin ?? ""}/${f.author}`);
    else if (f.tag) params.append(f.not ? "notTag" : "tag", f.tag);
    else if (f.plugin) params.append(f.not ? "notScope" : "scope", f.collection ? `${f.plugin}/${f.collection}` : f.plugin);
    else for (const key of PLAIN) if (f[key]) params.append(key, f[key]);
  }
  const rest = { q: nav.q || undefined, ...nav.sort, post: nav.post, page: nav.page, view: nav.view, settings: nav.settings };
  for (const [key, value] of Object.entries(rest)) if (value !== undefined) params.append(key, value);
  return params.size ? `?${params}` : "";
}

const VIEW = "bookmarkest.view";
const read = () => {
  const nav = parse(location.search);
  try {
    nav.view ??= parse(`view=${localStorage.getItem(VIEW)}`).view; // an address without a view opens on the last one picked
  } catch {}
  return { search: serialize(nav), nav };
};
/** A link shared to the installed web app (its manifest's share target) at /save?url=&text=; a phone's share sheet often puts it in the text. */
const save = location.pathname === "/save" ? new URLSearchParams(location.search) : undefined;
export const shared = save && (save.get("url") || save.get("text")?.match(/https?:\/\/\S+/)?.[0] || undefined);
let current = read();
history.replaceState(history.state, "", (save ? "/" : location.pathname) + current.search); // so every entry carries its view
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
addEventListener("popstate", () => {
  current = read();
  emit();
});

export function librarySort({ q, sort }: Nav): Sort {
  return q || sort.sort ? sort : { ...sort, sort: "saved" };
}

export const useNav = () =>
  useSyncExternalStore(
    (listener) => (listeners.add(listener), () => void listeners.delete(listener)),
    () => current.nav,
  );

/** push: a move Back should undo (a sidebar pick, opening something, the view); replace: refining where you are (search, sort). */
export function navigate(patch: Partial<Nav>, how: "push" | "replace" = "push") {
  const nav = { ...current.nav, ...patch };
  const search = serialize(nav);
  if (search === current.search) return;
  try {
    if (patch.view) localStorage.setItem(VIEW, patch.view);
  } catch {}
  // Each entry remembers the one it was pushed from, for leave().
  if (how === "push") history.pushState({ from: current.search }, "", location.pathname + search);
  else history.replaceState(history.state, "", location.pathname + search);
  current = { search, nav };
  emit();
}

/** Closes something (a post, Settings): back to the entry it was opened from when that is ours, so Back does not reopen it. */
export function leave(patch: Partial<Nav>) {
  if (history.state?.from === serialize({ ...current.nav, ...patch })) history.back();
  else navigate(patch, "replace");
}
