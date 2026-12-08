import { api } from "./api.ts";

/** Settled before the app renders: whether this is the hosted web app, and its session. */
export const runtime = await api("GET /api/runtime").catch(() => ({ hosted: false }) as const);

// Installable on a phone, where its share sheet sends links to /save.
if (runtime.hosted) navigator.serviceWorker?.register("/sw.js").catch(() => {});
