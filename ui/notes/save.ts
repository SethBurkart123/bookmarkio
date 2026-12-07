// Autosave for pages and bookmark notes. A draft lives here, outside React, until the server acknowledges it:
// one PATCH at a time per key, the latest value per field wins, a refused save retries with backoff, and what is
// unacknowledged when the window hides is kept in localStorage and offered again on the next start.
type Body = Record<string, string>;
type Draft = {
  url: string;
  body: Body;
  base: Body; // per field, the server's value it was typed on
  sends: number;
  queue: Promise<unknown>;
  timer?: ReturnType<typeof setTimeout>;
  retry: number; // the next retry's delay; 0 while saves succeed
};

const STORE = "bookmarkest:drafts";
const drafts = new Map<string, Draft>();
const server: Record<string, Body> = {}; // the last value the server is known to have, per key and field
const edits: Record<string, number> = {};

/** The unacknowledged fields for key, or undefined when everything has been saved. */
export const pending = (key: string) => drafts.get(key)?.body;
/** Counts edits to key, so a response that started before one can tell it is stale. */
export const revision = (key: string) => edits[key] ?? 0;
/** Tells the queue what the server has, so a draft knows what it was typed on. */
export const loaded = (key: string, values: Body) => void Object.assign((server[key] ??= {}), values);

/** Merges patch into key's draft and saves it after a pause. */
export function draft(key: string, url: string, patch: Body) {
  const d = drafts.get(key) ?? { url, body: {}, base: {}, sends: 0, queue: Promise.resolve(), retry: 0 };
  drafts.set(key, d);
  for (const field in patch) if (!(field in d.body)) d.base[field] = server[key]?.[field] ?? "";
  Object.assign(d.body, patch);
  edits[key] = revision(key) + 1;
  clearTimeout(d.timer);
  d.timer = setTimeout(() => void flush(key), 500);
}

/** Sends key's draft after any send already on its way. Rejects once per failure streak, for the app's toast; the draft stays and retries. */
export function flush(key: string, keepalive = false): Promise<unknown> {
  const d = drafts.get(key);
  if (!d) return Promise.resolve();
  clearTimeout(d.timer);
  d.sends++;
  const run = d.queue
    .then(() => send(key, d, keepalive))
    .then(
      () => void (d.retry = 0),
      (e) => {
        const first = !d.retry;
        d.retry = Math.min(d.retry * 2 || 2000, 30_000);
        // A 400 refuses the body itself: sending it again cannot succeed, the next edit will.
        if (e.status !== 400) d.timer = setTimeout(() => void flush(key), d.retry);
        if (first) throw e;
      },
    )
    .finally(() => {
      d.sends--;
      if (!d.sends && !Object.keys(d.body).length && drafts.get(key) === d) drafts.delete(key);
      persist();
    });
  d.queue = run.catch(() => {});
  return run;
}

async function send(key: string, d: Draft, keepalive: boolean) {
  const body = { ...d.body };
  if (!Object.keys(body).length) return;
  const json = JSON.stringify(body);
  // Browsers refuse keepalive bodies over 64 KB; a bigger one goes as an ordinary request and localStorage covers it.
  const res = await fetch(d.url, { method: "PATCH", headers: { "content-type": "application/json" }, body: json, keepalive: keepalive && json.length < 60_000 });
  const value = await res.json().catch(() => ({}));
  if (res.status === 404) {
    d.body = {}; // deleted elsewhere: nothing left to save
    return;
  }
  if (!res.ok) throw Object.assign(new Error(value.error || `Saving failed (${res.status})`), { status: res.status });
  loaded(key, body);
  // Only what is still the value sent counts as saved; a field typed again meanwhile is now typed on what was sent.
  for (const field in body) {
    if (d.body[field] === body[field]) delete d.body[field];
    else d.base[field] = body[field]!;
  }
  dispatchEvent(new CustomEvent("bookmarkest:saved", { detail: { key, value } }));
}

function persist() {
  const left = [...drafts].filter(([, d]) => Object.keys(d.body).length).map(([key, d]) => [key, { url: d.url, body: d.body, base: d.base }]);
  try {
    if (left.length) localStorage.setItem(STORE, JSON.stringify(Object.fromEntries(left)));
    else localStorage.removeItem(STORE);
  } catch {} // storage full or blocked: the in-memory draft still saves while the window lives
}

// Hiding may be the last moment this window runs: write the drafts down, then try to send them.
function leave() {
  persist();
  for (const key of drafts.keys()) void flush(key, true).catch(() => {});
}
addEventListener("pagehide", leave);
document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && leave());
addEventListener("online", () => drafts.forEach((_, key) => void flush(key).catch(() => {})));

// A stored draft may have been saved after it was written down, or the document changed since: a field is sent
// again only while the server still has the value it was typed on.
async function replay(key: string, { url, body, base }: { url: string; body: Body; base: Body }) {
  const res = await fetch(url);
  if (!res.ok) return; // shortcut: an unreachable server at start drops the draft, upgrade if the server can be remote
  const now = await res.json();
  const kept = Object.fromEntries(Object.entries(body).filter(([field]) => (now[field] ?? "") === base[field]));
  if (!Object.keys(kept).length) return;
  loaded(key, Object.fromEntries(Object.keys(kept).map((field) => [field, base[field]!])));
  draft(key, url, kept);
  void flush(key);
}

try {
  const stored: Record<string, { url: string; body: Body; base: Body }> = JSON.parse(localStorage.getItem(STORE) ?? "{}");
  localStorage.removeItem(STORE);
  for (const [key, entry] of Object.entries(stored)) void replay(key, entry).catch(() => {});
} catch {}
