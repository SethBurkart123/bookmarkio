// Pages' live documents kept on this device, for an app that opens them without its server (iOS): each page's whole
// document, and whether it holds edits the server hasn't confirmed. Off until keepDocuments() is called; the desktop's
// server is on the same computer.
import * as Y from "yjs";
import { send } from "../api.ts";

type Kept = { state: Uint8Array; unsent: boolean };
let database: Promise<IDBDatabase> | undefined;

const done = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
const base64 = (bytes: Uint8Array) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
const documents = async (mode: IDBTransactionMode) => (await database!).transaction("documents", mode).objectStore("documents");

/** Keeps every page opened from now on, and sends the server what earlier pages couldn't. */
export function keepDocuments() {
  const opening = indexedDB.open("bookmarkio-documents", 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore("documents");
  database = done(opening);
  database.catch(() => (database = undefined)); // storage blocked: pages work as they do without this
  void sendKept();
  addEventListener("online", () => void sendKept());
}

export async function readKept(page: string): Promise<Kept | undefined> {
  if (!database) return;
  return done<Kept | undefined>((await documents("readonly")).get(page)).catch(() => undefined);
}

/** What another view of the same page kept since joins doc first, as an edit of its own, so it still waits for the server. */
export async function keepDocument(page: string, doc: Y.Doc, unsent: () => boolean) {
  if (!database) return;
  const store = await documents("readwrite");
  const kept = await done<Kept | undefined>(store.get(page));
  if (kept) Y.applyUpdate(doc, kept.state, keepDocument);
  await done(store.put({ state: Y.encodeStateAsUpdate(doc), unsent: unsent() }, page));
}

export async function dropKept(page: string) {
  if (database) await done((await documents("readwrite")).delete(page));
}

/** Pages closed with edits the server never got: sent in the background, whether or not they are opened again. */
async function sendKept() {
  if (!database) return;
  const store = await documents("readonly");
  const [pages, all] = await Promise.all([done(store.getAllKeys()), done<Kept[]>(store.getAll())]);
  for (const [i, { state, unsent }] of all.entries()) {
    if (!unsent) continue;
    const page = String(pages[i]);
    try {
      await send("POST", `/api/docs/${page.split("/").map(encodeURIComponent).join("/")}/sync`, { update: base64(state) });
      // Only this copy was confirmed: an edit kept meanwhile still waits.
      const again = await documents("readwrite");
      const now = await done<Kept | undefined>(again.get(page));
      if (now && indexedDB.cmp(now.state, state) === 0) await done(again.put({ state, unsent: false }, page));
    } catch (e) {
      if ((e as { status?: number }).status === 404) await dropKept(page); // deleted, or no longer shared with this person
    }
  }
}
