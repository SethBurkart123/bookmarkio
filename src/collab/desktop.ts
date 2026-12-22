// The desktop app's one live-document service, shared by the page routes, the sync client and the local server.
import { hostname, userInfo } from "node:os";
import type { Page, SyncRole } from "../contracts";
import type { Replica } from "../device-sync/replica";
import { db, emit, store } from "../store";
import { localCollab, type Remote } from "./local";
import type { PresenceUser } from "./room";

export type Profile = PresenceUser & { email?: string; role?: SyncRole };
let remote: () => Remote | null = () => null;
let replica: () => Pick<Replica, "syncedText" | "references"> | undefined = () => undefined;

const readPage = (id: string): Page | undefined => {
  const row = db.query<{ doc: string }, [string]>("SELECT doc FROM pages WHERE id=?").get(id);
  return row ? (JSON.parse(row.doc) as Page) : undefined;
};

/** The name and colour this app shows on carets: the sync account's, or the computer user's until one is set up. */
export function profile(): Profile {
  const saved = store.setting<Profile | null>("deviceSync.profile", null);
  if (saved) return saved;
  const local = store.setting<Partial<Profile>>("profile", {});
  let name = local.name;
  if (!name) {
    try {
      const user = userInfo().username;
      name = user ? user[0]!.toUpperCase() + user.slice(1) : "You";
    } catch {
      name = "You";
    }
  }
  return { id: "local", name, color: local.color ?? "#2563eb" };
}

/** What this computer calls itself to a sync server: "Ada's MacBook Pro" reads better than a hostname, but this is what there is. */
export const deviceName = () => hostname().replace(/\.local$/, "") || "Desktop";

// A document is one across devices, so it names posts as sync does; the page here names them as this device does.
const wire = (markdown: string) => replica()?.references(markdown, true) ?? markdown;

export const collab = localCollab(db, {
  wire,
  pageMarkdown(id) {
    const page = readPage(id);
    return page && !page.kind ? wire(page.markdown) : undefined;
  },
  writeMarkdown(id, markdown) {
    const page = readPage(id);
    if (!page || page.kind) return;
    // Not pages.update: this text came from the document, and must not go back into it.
    const next: Page = { ...page, markdown: replica()?.references(markdown, false) ?? markdown, updatedAt: new Date().toISOString(), revision: (page.revision ?? 0) + 1 };
    db.query("INSERT OR REPLACE INTO pages (id, doc) VALUES (?, ?)").run(id, JSON.stringify(next));
    notify(id);
  },
  syncedText: (page) => replica()?.syncedText(page),
  remote: () => remote(),
  me: profile,
});

let notify: (id: string) => void = (id) => void emit({ type: "page.deleted", ids: [id] });
/** pages.ts registers how a changed page is announced (it builds the summary with its excerpt). */
export function onPageWritten(fn: (id: string) => void) {
  notify = fn;
}
/** The sync client registers where the server is, once signed in to one that has page documents. */
export function setRemote(source: () => Remote | null) {
  remote = source;
  collab.remoteChanged();
}
/** The sync client registers what it knows of a page's last exchanged text and of posts' names on other devices. */
export function setReplica(source: typeof replica) {
  replica = source;
}
