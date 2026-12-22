import { z } from "zod";
import type { Attachment, CollectionShare, DeviceSyncProgress, DeviceSyncState, SearchIndex, SyncPerson, SyncServerInfo } from "../contracts";
import { collab, deviceName, setRemote, setReplica } from "../collab/desktop";
import { notifyPage } from "../pages";
import { db, emit, store, subscribe } from "../store";
import { downloadAttachments, uploadAttachments } from "./blobs";
import { Replica, type Change } from "./replica";

type Session = { remote: string; email: string; token: string; live?: boolean; server?: string };
const change = z.object({ entity: z.enum(["bookmark","page","tag","collection","view"]), id: z.string().min(1), field: z.string().min(1), value: z.json(), stamp: z.string().regex(/^\d{16}-[0-9a-f-]{36}$/) });
const result = z.object({ cursor: z.number().int().nonnegative(), more: z.boolean(), changes: z.array(change).max(256) });
const share = z.object({
  id: z.string().min(1), plugin: z.string(), collection: z.string(),
  kind: z.enum(["source", "tag", "page"]).default("source"), targetId: z.string().default(""),
  title: z.string().default(""), description: z.string().default(""), slug: z.string().default(""), includeNotes: z.boolean().default(false),
  subpages: z.boolean().default(false), indexing: z.boolean().default(false),
});
const incomingAttachments = z.array(z.object({
  type: z.enum(["image", "video", "other"]), url: z.string(), path: z.string().optional(), bytes: z.number().int().nonnegative().optional(), sha256: z.string().optional()
}));
const archiveFields = {
  article: z.object({
    markdown: z.string(), archivedAt: z.iso.datetime(), byline: z.string().optional(), siteName: z.string().optional(),
    wordCount: z.number().int().nonnegative(), readingMinutes: z.number().int().positive(),
  }),
  pdf: z.object({ text: z.string(), status: z.enum(["searchable", "no-text", "unavailable"]), pages: z.number().int().nonnegative().optional() }),
};
const normalPoll = 15_000;
const maxPushBytes = 7 * 1024 * 1024;

/**
 * Hosts where plain HTTP is fine: this computer, the local network, and Tailscale (whose WireGuard tunnel already
 * encrypts everything end to end). Anywhere else on the internet needs HTTPS.
 */
export function privateHost(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".ts.net") || host.endsWith(".internal") || host.endsWith(".lan") || host.endsWith(".home.arpa") || !host.includes(".") && !host.includes(":")) return true;
  if (host === "::1" || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host)) return true; // loopback, unique local (Tailscale's fd7a:115c:a1e0::/48), link-local
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)?.slice(1).map(Number);
  if (!v4 || v4.some((n) => n > 255)) return false;
  const [a, b] = v4 as [number, number];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

export function remoteAddress(input: string) {
  const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(input.trim()) ? input.trim() : (privateHost(input.trim().split(/[/:]/)[0]!) ? "http://" : "https://") + input.trim());
  if (url.username || url.password || url.search || url.hash) throw new Error("Enter just the server's address, like http://my-mac.tailnet.ts.net:4786");
  if (!(url.protocol === "https:" || (url.protocol === "http:" && privateHost(url.hostname))))
    throw new Error("Use https:// for a server on the internet. Plain http:// works on your own network and over Tailscale");
  return url.href.replace(/\/+$/, "");
}

const serverInfo = z.object({
  name: z.string(), version: z.string(), protocol: z.number(), registration: z.enum(["open", "invite", "closed"]),
  firstRun: z.boolean(), features: z.array(z.string()),
});
const person = z.object({ id: z.string(), email: z.string(), name: z.string(), color: z.string(), role: z.enum(["admin", "member"]) });

/** What a server says about itself. A server from before profiles has no such route: it reads as an older, open one. */
export async function probe(input: string): Promise<SyncServerInfo & { remote: string }> {
  const remote = remoteAddress(input);
  let res: Response;
  try {
    res = await fetch(remote + "/v1/server", { redirect: "error", signal: AbortSignal.timeout(8000) });
  } catch (e) {
    const reason = (e as Error).name === "TimeoutError" ? "didn't answer within 8 seconds" : "couldn't be reached";
    throw new Error(`${new URL(remote).host} ${reason}. Check the address, and that this computer is on the same network or Tailscale`);
  }
  if (res.status === 404 || res.status === 401 || res.status === 405) return { remote, name: new URL(remote).hostname, version: "", protocol: 1, registration: "open", firstRun: false, features: [] };
  if (!res.ok) throw new Error(`That address answered, but not as a Bookmarkio sync server (${res.status})`);
  const parsed = serverInfo.safeParse(await res.json().catch(() => null));
  if (!parsed.success) throw new Error("That address answered, but not as a Bookmarkio sync server");
  return { remote, ...parsed.data };
}

async function request(remote: string, path: string, init: RequestInit = {}, token?: string, signal?: AbortSignal) {
  const headers = new Headers(init.headers);
  if (token) headers.set("authorization", "Bearer " + token);
  const timeout = AbortSignal.timeout(path.startsWith("/v1/blobs/") ? 180_000 : 30_000);
  const response = await fetch(remote + path, { ...init, headers, redirect: "error", credentials: "omit", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!response.ok && !(init.method === "HEAD" && response.status === 404)) {
    const error = await response.json().catch(() => null);
    throw new Error(typeof error?.error === "string" ? error.error : `Sync server returned ${response.status}`);
  }
  return response;
}

const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const account = z.object({
  email: z.string(), plan: z.enum(["free", "pro", "pro_plus"]), trialEndsAt: z.number().nullable(),
  storageBytes: z.number(), storageLimitBytes: z.number().nullable(), shareCount: z.number(), shareLimit: z.number().nullable(),
  billingEnabled: z.boolean(), checkoutEnabled: z.boolean(), portalEnabled: z.boolean(), passwordResetEnabled: z.boolean(),
});

export async function requestReset(remote: string, email: string) {
  await request(remoteAddress(remote), "/v1/password-reset/request", post({ email }));
}

export class DeviceSync {
  private session = store.setting<Session | null>("deviceSync.session", null);
  private profile = store.setting<SyncPerson | null>("deviceSync.profile", null);
  private profileAt = 0;
  private lastSync = store.setting<number | null>("deviceSync.lastSync", null);
  private replica?: Replica;
  private progress: DeviceSyncProgress | null = null;
  private error: string | null = null;
  private controller = new AbortController();
  private due = Infinity;
  private timer?: ReturnType<typeof setTimeout>;
  private run?: Promise<void>;
  private unsubscribe: () => void;
  private loginPending = false;
  private failures = 0;

  constructor(private index: SearchIndex) {
    setReplica(() => this.local());
    setRemote(() => this.session?.live ? { url: this.session.remote, token: this.session.token, binding: JSON.stringify([this.session.remote, this.session.email]) } : null);
    this.unsubscribe = subscribe(event => {
      if (["bookmark","page","page.deleted","account.deleted","tags"].includes(event.type) && this.session && !this.run && !this.failures) this.schedule(500);
    });
    if (this.session) this.schedule(0);
    if (this.session && !this.session.live) void this.upgrade().catch(() => {});
  }

  state(): DeviceSyncState {
    return { remote: this.session?.remote ?? null, email: this.session?.email ?? null,
      status: !this.session ? "disconnected" : this.run ? "syncing" : this.error ? "error" : "idle",
      lastSync: this.lastSync, error: this.error, progress: this.progress && { ...this.progress },
      user: this.session ? this.profile : null,
      server: this.session ? { name: this.session.server ?? new URL(this.session.remote).hostname, live: !!this.session.live } : null };
  }

  /** A server without live documents when this app signed in may have been upgraded since: asks again at each start. */
  private async upgrade() {
    const session = this.session!;
    const info = await probe(session.remote);
    if (this.session !== session) return;
    const live = info.protocol >= 2 && info.features.includes("collab");
    if (live) collab.rebind(); // documents here merge from the text last exchanged, not from what they began as
    this.session = { ...session, live, server: info.name };
    store.setSetting("deviceSync.session", this.session);
    collab.remoteChanged();
    if (this.session.live) await this.refreshProfile();
  }

  private local() {
    return this.replica ??= new Replica(db, (entity, id) => {
      if (entity === "page") {
        if (!db.query("SELECT 1 FROM pages WHERE id=?").get(id)) collab.forget(id);
        return notifyPage(id);
      }
      if (entity === "tag") { emit({ type: "tags" }); return; }
      const b = store.bookmark(id);
      emit({ type: "bookmark", id, accountId: b?.accountId ?? "" });
      void (b ? this.index.upsert(b) : this.index.remove(id)).catch(e => console.warn("Indexing synced bookmark:", e));
    }, { active: () => !!this.session?.live, has: (page) => collab.has(page) });
  }

  private schedule(delay: number) {
    const due = Date.now() + delay;
    if (due >= this.due) return;
    this.due = due;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.sync().catch(() => {}); }, delay);
    this.timer.unref();
  }

  private requireSession(): Session {
    if (!this.session) throw new Error("Connect to a sync server first");
    return this.session;
  }

  private fetch = (path: string, init?: RequestInit) => {
    const session = this.requireSession();
    return request(session.remote, path, init, session.token, this.controller.signal);
  };

  async connect(remote: string, email: string, password: string, register: boolean, extra: { name?: string; invite?: string } = {}) {
    if (this.loginPending) throw new Error("A sign-in is already in progress");
    this.loginPending = true; // before the probe: two sign-ins at once must not both get through
    const signal = this.controller.signal;
    try {
      const info = await probe(remote);
      remote = info.remote;
      if (this.session && (this.session.remote !== remote || this.session.email !== email.trim().toLowerCase())) throw new Error("Disconnect before changing sync accounts");
      const res = await request(remote, register ? "/v1/register" : "/v1/login", post({ email, password, device: deviceName(), ...extra }), undefined, signal);
      const auth = z.object({ token: z.string().min(1), email: z.email(), user: person.optional() }).parse(await res.json());
      signal.throwIfAborted();
      const binding = JSON.stringify([remote,auth.email]);
      if (store.setting<string | null>("deviceSync.binding", null) !== binding) {
        db.transaction(() => {
          // Before the replica forgets what it last exchanged: that text is what a server's copy is merged against.
          collab.rebind(); // documents here are news to this server or account
          this.local().reset();
          store.setSetting("deviceSync.binding", binding);
          store.setSetting("deviceSync.lastSync", null);
        })();
        this.lastSync = null;
      }
      const previous = this.session;
      const { user, ...login } = auth;
      this.session = { remote, ...login, live: info.protocol >= 2 && info.features.includes("collab"), server: info.name };
      store.setSetting("deviceSync.session", this.session);
      this.profile = user ?? null;
      store.setSetting("deviceSync.profile", this.profile);
      collab.remoteChanged();
      if (previous) void request(previous.remote, "/v1/logout", post({}), previous.token).catch(() => {});
      this.error = null;
      this.failures = 0;
      this.schedule(0);
      return this.state();
    } finally { this.loginPending = false; }
  }

  async disconnect() {
    const previous = this.session;
    this.session = null;
    store.setSetting("deviceSync.session", null);
    this.profile = null;
    store.setSetting("deviceSync.profile", null);
    collab.remoteChanged();
    this.controller.abort();
    this.due = Infinity;
    clearTimeout(this.timer);
    await this.run?.catch(() => {});
    this.controller = new AbortController();
    this.error = null;
    this.failures = 0;
    if (previous) await request(previous.remote, "/v1/logout", post({}), previous.token).catch(() => {});
  }

  sync(): Promise<void> {
    this.requireSession();
    if (this.run) return this.run;
    clearTimeout(this.timer);
    this.due = Infinity;
    this.error = null;
    const signal = this.controller.signal;
    this.progress = { phase: "preparing", changesDone: 0, changesTotal: 0, filesDone: 0, filesTotal: 0, bytesDone: 0, bytesTotal: 0 };
    this.run = this.exchange(signal, this.progress).then(() => {
      this.failures = 0;
      const now = Date.now();
      if (!this.lastSync || now - store.setting("deviceSync.lastSync", 0) >= 60_000) store.setSetting("deviceSync.lastSync", now);
      // A name or colour changed on another device reaches this one's carets within a few minutes.
      if (this.session?.live && now - this.profileAt > 5 * 60_000) {
        this.profileAt = now;
        void this.refreshProfile().catch(() => {});
      }
      this.lastSync = now;
    }).catch(e => {
      if (!signal.aborted) { this.error = e instanceof Error ? e.message : String(e); this.failures++; }
      throw e;
    }).finally(() => {
      this.progress = null;
      this.run = undefined;
      if (this.session && !signal.aborted) this.schedule(Math.min(300_000, normalPoll * 2 ** Math.min(5, this.failures)));
    });
    return this.run;
  }

  private async exchange(signal: AbortSignal, progress: DeviceSyncProgress) {
    const replica = this.local();
    const documents = new Set<string>();
    while (replica.captureBatch()) {
      signal.throwIfAborted();
      await Bun.sleep(0);
    }
    for (;;) {
      signal.throwIfAborted();
      const sent: Change[] = [];
      const wire: Change[] = [];
      let size = 0;
      const batch = replica.outbound();
      progress.changesTotal = progress.changesDone + replica.pendingFields();
      progress.phase = "uploading_media";
      for (const c of batch) {
        const item = c.entity === "bookmark" && c.field === "attachments" && Array.isArray(c.value)
          ? { ...c, value: await uploadAttachments(c.value as Attachment[], this.fetch, progress) } : c;
        const bytes = Buffer.byteLength(JSON.stringify(item)) + 1;
        if (sent.length && size + bytes > maxPushBytes) break;
        size += bytes;
        wire.push(item);
        sent.push(c);
      }
      progress.phase = wire.length ? "uploading_changes" : "downloading_changes";
      const page = result.parse(await (await this.fetch("/v1/exchange", post({ cursor: replica.cursor, changes: wire }))).json());
      if (page.cursor < replica.cursor || (page.more && page.cursor === replica.cursor)) throw new Error("Sync server returned an invalid cursor");
      const received: Change[] = [];
      const incoming = page.changes.filter(c => !sent.some(local => local.entity === c.entity && local.id === c.id && local.field === c.field && local.stamp === c.stamp));
      progress.changesTotal += incoming.length;
      progress.phase = "downloading_media";
      for (const c of incoming) {
        if (c.entity === "bookmark" && (c.field === "article" || c.field === "pdf") && c.value !== null) {
          received.push({ ...c, value: archiveFields[c.field].parse(c.value) });
          continue;
        }
        received.push(c.entity === "bookmark" && c.field === "attachments" && Array.isArray(c.value)
          ? { ...c, value: await downloadAttachments(incomingAttachments.parse(c.value), this.fetch, progress) } : c);
      }
      signal.throwIfAborted();
      progress.phase = "downloading_changes";
      replica.apply(sent, received, page.cursor);
      for (const c of received) if (c.entity === "page" && c.field.startsWith("markdown:")) documents.add(c.id);
      progress.changesDone += sent.length + received.length;
      if (!page.more && !replica.pending()) {
        // Page text that moved on the server, and pages edited here that nobody has open: their documents sync now.
        if (this.session?.live) await collab.syncDocuments(documents);
        // An older server sends page text only as text: pages with a document here merge it in.
        else for (const id of documents) if (collab.has(id)) await collab.markdownChanged(id).catch(e => console.warn("Merging synced text into a page's document:", e));
        return;
      }
      await Bun.sleep(0);
    }
  }

  async account() { return account.parse(await (await this.fetch("/v1/account")).json()); }

  private async call(path: string, init?: RequestInit) {
    const res = await this.fetch(path, init);
    return res.status === 204 ? null : res.json();
  }
  async updateMe(patch: { name?: string; color?: string }) {
    this.profile = person.parse(await this.call("/v1/me", { ...post(patch), method: "PATCH" }));
    store.setSetting("deviceSync.profile", this.profile);
    return this.profile;
  }
  /** Fetches the profile once for a session made before profiles, or after another device changed it. */
  async refreshProfile() {
    if (!this.session?.live) return this.profile;
    this.profile = person.parse(await this.call("/v1/me"));
    store.setSetting("deviceSync.profile", this.profile);
    return this.profile;
  }
  devices() { return this.call("/v1/devices"); }
  signOutDevice(id: string) { return this.call("/v1/devices/" + encodeURIComponent(id), { method: "DELETE" }); }
  people() { return this.call("/v1/admin/users"); }
  setRole(id: string, role: string) { return this.call("/v1/admin/users/" + encodeURIComponent(id), { ...post({ role }), method: "PATCH" }); }
  removePerson(id: string) { return this.call("/v1/admin/users/" + encodeURIComponent(id), { method: "DELETE" }); }
  invites() { return this.call("/v1/admin/invites"); }
  invite(input: { maxUses?: number; days?: number }) { return this.call("/v1/admin/invites", post(input)); }
  revokeInvite(id: string) { return this.call("/v1/admin/invites/" + encodeURIComponent(id), { method: "DELETE" }); }
  serverSettings() { return this.call("/v1/admin/settings"); }
  async updateServer(patch: { name?: string; registration?: string }) {
    const settings = await this.call("/v1/admin/settings", { ...post(patch), method: "PATCH" });
    if (this.session && settings?.name) {
      this.session = { ...this.session, server: settings.name };
      store.setSetting("deviceSync.session", this.session);
    }
    return settings;
  }
  async changePassword(password: string, newPassword: string) {
    const { remote, email } = this.requireSession();
    await this.fetch("/v1/password", post({ password, newPassword }));
    await this.connect(remote, email, newPassword, false);
  }
  async billing(kind: "checkout" | "portal") {
    return z.object({ url: z.url({ protocol: /^https?$/ }) }).parse(await (await this.fetch("/v1/billing/" + kind, post({ plan: "pro" }))).json());
  }
  async deleteAccount(password: string) {
    await this.fetch("/v1/account", { ...post({ password }), method: "DELETE" });
    // A new account under the same address starts empty, so the next sign-in re-sends this library.
    store.setSetting("deviceSync.binding", null);
    await this.disconnect();
  }

  private withUrl(s: Omit<CollectionShare,"url">): CollectionShare {
    return { ...s, url: this.requireSession().remote + "/s/" + encodeURIComponent(s.slug || s.id) };
  }
  async shares() {
    const data = z.object({ shares: z.array(z.union([share, z.object({kind:z.literal("custom")})])) }).parse(await (await this.fetch("/v1/shares")).json());
    return data.shares.flatMap(s => s.kind === "custom" ? [] : [this.withUrl(s)]);
  }
  async share(input: unknown) {
    await this.sync();
    return this.withUrl(share.parse(await (await this.fetch("/v1/shares", post(input))).json()));
  }
  async updateShare(id: string, input: unknown) {
    const response = await this.fetch("/v1/shares/" + encodeURIComponent(id), { ...post(input), method: "PATCH" });
    return this.withUrl(share.parse(await response.json()));
  }
  /** Page sharing lives on the server: its routes pass through as they are, after this library's pages are there to share. */
  async sharing(method: string, path: string, body?: unknown) {
    if (method !== "GET" || path.startsWith("/v1/page-access/me/")) await this.sync().catch(() => {});
    const response = await this.fetch(path, method === "GET" ? {} : { ...post(body ?? {}), method });
    return response.json();
  }
  async revoke(id: string) { await this.fetch("/v1/shares/" + encodeURIComponent(id), { method: "DELETE" }); }

  stop() {
    this.unsubscribe();
    clearTimeout(this.timer);
    this.controller.abort();
  }
}
