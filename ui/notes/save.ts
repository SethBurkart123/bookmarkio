import { runtime } from "../runtime.ts";

// Autosave for pages and bookmark notes. A draft lives here, outside React, until the server acknowledges it:
// one PATCH at a time per key, the latest value per field wins, a refused save retries with backoff, and what is
// unacknowledged when the window hides is kept in localStorage and offered again on the next start. A draft the server
// cannot take as it stands (the document changed or vanished elsewhere) is held: never sent, never dropped, until the
// user keeps, copies or discards it (see held.tsx).
type Held = "checking" | "conflict" | "missing";
type Body = Record<string, string>;
type Draft = {
  url: string;
  body: Body;
  base: Body; // per field, the server's value it was typed on
  pageRevision?: number;
  sends: number;
  queue: Promise<unknown>;
  timer?: ReturnType<typeof setTimeout>;
  retry: number; // the next retry's delay; 0 while saves succeed
  held?: Held; // while set, nothing is sent; "checking" is a stored draft not yet compared with the server
};

const account = runtime.hosted ? runtime.email : null;
const STORE = runtime.hosted ? `bookmarkio:drafts:${account ?? "signed-out"}` : "bookmarkest:drafts";
const accountHeaders: Record<string, string> = account ? { "x-bookmarkio-account": encodeURIComponent(account) } : {};
const written = new Map<string, string>(); // Only acknowledge the version this window recovered or wrote.
const drafts = new Map<string, Draft>();
const server: Record<string, Body> = {}; // the last value the server is known to have, per key and field
const pageRevisions: Record<string, number> = {};
const edits: Record<string, number> = {};
let snapshot: { key: string; state: Exclude<Held, "checking">; body: Body }[] = [];

/** The drafts waiting on the user. */
export const held = () => snapshot;
function hold(d: Draft, state: Held) {
  d.held = state;
  clearTimeout(d.timer);
  emit();
}
function emit() {
  snapshot = [...drafts].flatMap(([key, { held: state, body }]) => (state && state !== "checking" ? [{ key, state, body }] : []));
  dispatchEvent(new Event("bookmarkest:held"));
}

/** The unacknowledged fields for key, or undefined when everything has been saved. */
export const pending = (key: string) => drafts.get(key)?.body;
/** Counts edits to key, so a response that started before one can tell it is stale. */
export const revision = (key: string) => edits[key] ?? 0;
/** Tells the queue what the server has, so a draft knows what it was typed on. */
export function loaded(key: string, values: Body, pageRevision?: number) {
  Object.assign((server[key] ??= {}), values);
  if (pageRevision !== undefined) pageRevisions[key] = pageRevision;
}

/** Merges patch into key's draft and saves it after a pause. */
export function draft(key: string, url: string, patch: Body) {
  const d = drafts.get(key) ?? { url, body: {}, base: {}, pageRevision: pageRevisions[key], sends: 0, queue: Promise.resolve(), retry: 0 };
  drafts.set(key, d);
  for (const field in patch) if (!(field in d.body)) d.base[field] = server[key]?.[field] ?? "";
  Object.assign(d.body, patch);
  persist(key); // on disk before the pause ends
  edits[key] = revision(key) + 1;
  clearTimeout(d.timer);
  d.timer = setTimeout(() => void flush(key), 500);
}

/** Sends key's draft after any send already on its way. Rejects once per failure streak, for the app's toast; the draft stays and retries. */
export function flush(key: string, keepalive = false): Promise<unknown> {
  const d = drafts.get(key);
  if (!d || d.held) return Promise.resolve();
  clearTimeout(d.timer);
  d.sends++;
  const run = d.queue
    .then(() => send(key, d, keepalive))
    .then(
      () => void (d.retry = 0),
      (e) => {
        if (e.status === 404) return hold(d, "missing"); // deleted elsewhere: the draft waits for the user
        if (e.status === 409) {
          hold(d, "checking");
          void replay(key, d);
          return;
        }
        const first = !d.retry;
        d.retry = Math.min(d.retry * 2 || 2000, 30_000);
        // A 400 refuses the body itself: sending it again cannot succeed, the next edit will.
        const again = e.status !== 400;
        if (again && !d.held) {
          hold(d, "checking");
          setTimeout(() => void replay(key, d), d.retry);
        }
        if (first) throw new Error(again ? "Couldn't save. Retrying…" : e.message);
      },
    )
    .finally(() => {
      d.sends--;
      if (!d.sends && !Object.keys(d.body).length && drafts.get(key) === d) drafts.delete(key);
      persist(key);
    });
  d.queue = run.catch(() => {});
  return run;
}

async function send(key: string, d: Draft, keepalive: boolean) {
  const body = { ...d.body };
  if (!Object.keys(body).length || d.held) return;
  // A revision guards a page's text against an edit made elsewhere; a live page's text changes all the time, and a title edit needs no guard.
  const json = JSON.stringify({ ...body, expectedNote: body.note !== undefined ? d.base.note : undefined, revision: body.markdown !== undefined ? d.pageRevision : undefined });
  // Browsers refuse keepalive bodies over 64 KB; a bigger one goes as an ordinary request and localStorage covers it.
  const res = await fetch(d.url, { method: "PATCH", headers: { ...accountHeaders, "content-type": "application/json" }, body: json, keepalive: keepalive && json.length < 60_000 });
  const value = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(value.error || `Saving failed (${res.status})`), { status: res.status });
  // A title save can return markdown this editor has never seen. Its next edit still needs the older revision.
  const baseline = { ...server[key], ...body };
  if (value.revision !== undefined && ["title", "markdown"].every(field => value[field] === baseline[field])) {
    d.pageRevision = value.revision;
    pageRevisions[key] = value.revision;
  }
  loaded(key, body);
  // Only what is still the value sent counts as saved; a field typed again meanwhile is now typed on what was sent.
  for (const field in body) {
    if (d.body[field] === body[field]) delete d.body[field];
    else d.base[field] = body[field]!;
  }
  dispatchEvent(new CustomEvent("bookmarkest:saved", { detail: { key, value } }));
}

function persist(key: string) {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? "{}");
    const d = drafts.get(key);
    if (d && Object.keys(d.body).length) {
      saved[key] = { url: d.url, body: d.body, base: d.base, pageRevision: d.pageRevision, held: d.held === "checking" ? undefined : d.held };
      written.set(key, JSON.stringify(saved[key]));
    } else {
      if (JSON.stringify(saved[key]) !== written.get(key)) return;
      delete saved[key];
      written.delete(key);
    }
    if (Object.keys(saved).length) localStorage.setItem(STORE, JSON.stringify(saved));
    else localStorage.removeItem(STORE);
  } catch {} // If storage is full or blocked, the in-memory draft can still save.
}

// Hiding may be the last moment this window runs: write the drafts down, then try to send them.
function leave() {
  for (const key of drafts.keys()) void flush(key, true).catch(() => {});
}
addEventListener("pagehide", leave);
document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && leave());
addEventListener("online", () => drafts.forEach((_, key) => void flush(key).catch(() => {})));

// A stored draft is back in the map at once, held, so it shows and persists while the server is checked and no timer,
// pagehide or online can send it first. Fields the server already has are done; if any other field's document is no
// longer what it was typed on, the draft stays held for the user. An unreachable server is asked again, never a reason to drop it.
async function replay(key: string, d: Draft, wait = 2000) {
  if (drafts.get(key) !== d || d.held !== "checking") return;
  // no-cache, as a header an app in between can see: only the server can say what it has, not a copy kept for reading offline.
  const res = await fetch(d.url, { headers: { ...accountHeaders, "cache-control": "no-cache" } }).catch(() => undefined);
  const now: (Body & { revision?: number }) | undefined = res?.ok ? await res.json().catch(() => undefined) : undefined;
  if (drafts.get(key) !== d) return; // discarded meanwhile
  if (!res || (!now && res.status !== 404)) return void setTimeout(() => void replay(key, d, Math.min(wait * 2, 30_000)), wait);
  if (now && key.startsWith("page:")) d.pageRevision = now.revision ?? 0;
  if (now) for (const field in d.body) if ((now[field] ?? "") === d.body[field]) delete d.body[field];
  d.held = !now ? "missing" : Object.keys(d.body).some((field) => (now[field] ?? "") !== d.base[field]) ? "conflict" : undefined;
  if (d.held === "conflict" && now) for (const field in d.body) d.base[field] = now[field] ?? "";
  if (d.held) emit();
  else if (Object.keys(d.body).length) void flush(key).catch(() => {});
  else if (!d.sends) drafts.delete(key);
  persist(key);
}

/** Sends a conflicted draft over what the server has. */
export function keep(key: string) {
  const d = drafts.get(key);
  if (d?.held !== "conflict") return;
  d.held = undefined;
  emit();
  persist(key);
  void flush(key).catch(() => {});
}

/** Drops key's held draft, and reloads so no view keeps showing it. */
export function discard(key: string) {
  const d = drafts.get(key);
  if (!d?.held) return;
  clearTimeout(d.timer);
  drafts.delete(key);
  persist(key);
  emit();
  location.reload();
}

/** Takes on the drafts other windows left unsaved: on start, and when a window opened ahead of time gets something to show. */
export function recover() {
  try {
    const stored: Record<string, Pick<Draft, "url" | "body" | "base" | "pageRevision" | "held">> = JSON.parse(localStorage.getItem(STORE) ?? "{}");
    for (const [key, entry] of Object.entries(stored)) {
      if (drafts.has(key)) continue;
      const d: Draft = { ...entry, held: entry.held ?? "checking", sends: 0, queue: Promise.resolve(), retry: 0 };
      drafts.set(key, d);
      written.set(key, JSON.stringify(entry));
      if (d.held === "checking") void replay(key, d);
    }
    emit();
  } catch {}
}
recover();
