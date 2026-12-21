import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { formatShortcut, hasModifier, isMacPlatform, matchesShortcut, parseShortcut, useIsMac } from "@/components/fluid/command-menu";
import { typing } from "./keys.ts";

/** Every key the app answers to, by default. Modifiers come first, in this order: mod, ctrl, alt, shift. */
export const ACTIONS = [
  { id: "select", label: "Select post", group: "Posts", combo: "x" },
  { id: "archive", label: "Archive post", group: "Posts", combo: "e" },
  { id: "delete", label: "Delete post", group: "Posts", combo: "backspace" },
  { id: "tag", label: "Add tag", group: "Posts", combo: "t" },
  { id: "note", label: "Edit note", group: "Posts", combo: "n" },
  { id: "copy", label: "Copy link", group: "Posts", combo: "l" },
  { id: "open", label: "Open original", group: "Posts", combo: "o" },
  { id: "reload", label: "Reload full post", group: "Posts", combo: "shift+r" },
  { id: "add-link", label: "Add link", group: "Add", combo: "mod+i" },
  { id: "add-page", label: "Create new page", group: "Add", combo: "mod+e" },
  { id: "add-folder", label: "Create new folder", group: "Add", combo: "mod+j" },
  { id: "view", label: "Switch view", group: "View", combo: "v" },
  { id: "sidebar", label: "Toggle sidebar", group: "View", combo: "mod+b" },
  { id: "search", label: "Focus search", group: "View", combo: "/" },
  // Bare keys, so Ctrl/⌘ with + − 0 stay the browser's own page zoom.
  { id: "zoom-in", label: "Zoom timeline in", group: "Timeline", combo: "=" },
  { id: "zoom-out", label: "Zoom timeline out", group: "Timeline", combo: "-" },
  { id: "zoom-reset", label: "Reset timeline zoom", group: "Timeline", combo: "0" },
  { id: "palette", label: "Open command menu", group: "App", combo: "mod+k" },
  { id: "settings", label: "Open Settings", group: "App", combo: "mod+," },
  { id: "keys", label: "Show keyboard shortcuts", group: "App", combo: "?" },
] as const;
export type ActionId = (typeof ACTIONS)[number]["id"];

// Keys the lists, the table and the dialogs need as they are.
const RESERVED = ["escape", "enter", "space", "tab", "arrowup", "arrowdown", "arrowleft", "arrowright", "j", "k", "mod+a"];

const STORE = "bookmarkest:keys";
const read = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? "{}") ?? {};
  } catch {
    return {};
  }
};
/** What the user changed: an action's id and its combo, or "" for none. */
let overrides = read();
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));
const save = (next: typeof overrides) => {
  overrides = next;
  try {
    localStorage.setItem(STORE, JSON.stringify(next));
  } catch {} // private windows refuse storage; the change still holds until reload
  listeners.forEach((l) => l());
};

export const combo = (id: ActionId) => overrides[id] ?? ACTIONS.find((a) => a.id === id)!.combo;
export const setBinding = (id: ActionId, keys: string) => save({ ...overrides, [id]: keys });
export const resetBinding = (id: ActionId) => save(Object.fromEntries(Object.entries(overrides).filter(([k]) => k !== id)));
export const resetAll = () => save({});
export const useBinding = (id?: ActionId) => useSyncExternalStore(subscribe, () => (id ? combo(id) : ""));
/** Every change of a binding, for what lists several. */
export const useBindings = () => useSyncExternalStore(subscribe, () => overrides);

// The handlers: whichever component owns a behavior registers it, undefined when it doesn't apply right now.
type Slot = { fn?: () => void };
const slots = new Map<ActionId, Set<Slot>>();
let live = new Set<ActionId>();
const watchers = new Set<() => void>();
const handler = (id: ActionId) => [...(slots.get(id) ?? [])].reverse().find((s) => s.fn)?.fn;
const refresh = () => {
  const next = new Set(ACTIONS.filter((a) => handler(a.id)).map((a) => a.id));
  if (next.size === live.size && [...next].every((id) => live.has(id))) return;
  live = next;
  watchers.forEach((w) => w());
};

/** Runs `fn` when the action's key is pressed. Never stale: the latest `fn` runs. */
export function useAction(id: ActionId, fn?: () => void) {
  const slot = useRef<Slot>({}).current;
  slot.fn = fn;
  useEffect(() => {
    slots.set(id, (slots.get(id) ?? new Set()).add(slot));
    return () => {
      slots.get(id)!.delete(slot);
      refresh();
    };
  }, [id]);
  useEffect(refresh, [!!fn]);
}

/** The actions that have a handler now, which is what applies to the current selection. */
export const useAvailable = () => useSyncExternalStore((w) => (watchers.add(w), () => void watchers.delete(w)), () => live);
export const run = (id: ActionId) => handler(id)?.();

/** The caps to show for an action; with `onlyLive`, none while nothing answers its key. */
export function useCaps(id?: ActionId, onlyLive?: boolean) {
  const keys = useBinding(id);
  const mac = useIsMac();
  const on = useAvailable().has(id!);
  return useMemo(() => (onlyLive && !on ? [] : formatShortcut(keys, mac)), [keys, mac, on, onlyLive]);
}

export const matchesBinding = (e: KeyboardEvent, keys: string) => {
  if (e.shiftKey && !/\bshift\b/.test(keys) && e.key.length === 1 && e.key !== e.key.toLowerCase()) return false; // "e" is not Shift+E
  const { key, code, metaKey, ctrlKey, altKey, shiftKey } = e;
  return matchesShortcut({ key: key === "Delete" ? "Backspace" : key, code, metaKey, ctrlKey, altKey, shiftKey }, parseShortcut(keys));
};

window.addEventListener("keydown", (e) => {
  if (e.repeat || e.defaultPrevented) return;
  for (const { id } of ACTIONS) {
    const keys = combo(id);
    const fn = handler(id);
    if (!keys || !fn || !matchesBinding(e, keys)) continue;
    // A bare key is for fields and menus; a modifier combo works from anywhere.
    if (!hasModifier(parseShortcut(keys)) && (typing(e) || (e.target as Element).closest?.("[role=menu]"))) return;
    e.preventDefault();
    return fn();
  }
});

/** The combo a key press makes, as a binding is written; nothing for a modifier alone. */
export function recorded(e: KeyboardEvent) {
  if (["Meta", "Control", "Alt", "Shift"].includes(e.key)) return;
  // ⌥ turns letters into symbols, so the physical key names them.
  const key = e.altKey && /^(Key|Digit)/.test(e.code) ? e.code.slice(-1).toLowerCase() : e.key === " " ? "space" : e.key.toLowerCase();
  const mac = isMacPlatform();
  const symbol = key.length === 1 && !/[a-z0-9]/.test(key); // Shift is already in "?"
  return [(mac ? e.metaKey : e.ctrlKey) && "mod", (mac ? e.ctrlKey : e.metaKey) && (mac ? "ctrl" : "meta"), e.altKey && "alt", e.shiftKey && !symbol && "shift", key].filter(Boolean).join("+");
}

/** Why `id` can't take these keys, or undefined when it can. */
export function refusal(id: ActionId, keys: string) {
  if (RESERVED.includes(keys)) return "Reserved";
  const other = ACTIONS.find((a) => a.id !== id && combo(a.id) === keys);
  return other && `Used by ${other.label}`;
}
