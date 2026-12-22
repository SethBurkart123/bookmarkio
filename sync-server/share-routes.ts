import type { Database } from "bun:sqlite";
import { canEdit, ROLE_LABEL, type Database as PageDatabase } from "../src/contracts";
import { browserBlob } from "./blobs";
import type { Permissions, Role, Viewer } from "./permissions";
import { projectShare, type ShareTarget } from "./public-data";
import { shareTarget, type publicationStore } from "./publications";
import { collectionFeed } from "./rss";
import { renderNotice, renderSharedPage, renderShowcase, type SharedCrumb } from "./showcase";
import { WriteError } from "./writes";

type Session = { owner: number; email: string };
type Body = (req: Request) => Promise<Record<string, unknown>>;
type Publications = ReturnType<typeof publicationStore>;
type Profile = { id: string; name: string; color: string };

/** A page id as one path segment; parentheses too, as a page's address also goes into a markdown link. */
export const segment = (id: string) => encodeURIComponent(id).replace(/[()']/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
/** The iPhone and iPad app opens a page's link; a server of one's own can't have universal links. */
const appLink = (url: string) => "bookmarkio://open?url=" + encodeURIComponent(url);
export const decodeSegment = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return "";
  }
};

/**
 * The headers of every page a share serves to a browser: nothing cached, no referrer, no framing, no scripts from
 * elsewhere. index lets search engines list it (a publication that asks to be found).
 */
export const shareHeaders = (type = "text/html; charset=utf-8", index = false) => ({
  "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY",
  ...(index ? {} : { "X-Robots-Tag": "noindex, nofollow" }),
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  "Content-Type": type,
});

/**
 * Everything sharing serves over HTTP. Who may see what is decided in permissions.ts; this file only routes and renders.
 * - api: the share panel (/v1/page-access/...), pages shared with you (/v1/shared-pages) and publications (/v1/shares).
 * - serve: the pages a browser opens: a publication (/s/...), a page by its link (/p/...) or by invite (/page/...).
 */
export function shareRoutes(db: Database, permissions: Permissions, publications: Publications, opts: {
  blobs: (owner: number) => string; origin: (req: Request) => string; body: Body;
  /** The account behind an email, for names and colours in the panel. */
  profile?: (email: string) => Profile | undefined;
  /** The web app's editor for a page opened by its link; none where the server doesn't serve the web app. */
  editor?: () => Response;
  /** Called after a change to who can open an owner's pages. */
  changed?: (owner: number) => void;
  /** The bookmarks a database's library sources bring, for a shared database page. */
  sourceRows?: (owner: number, database: PageDatabase) => string[];
}) {
  const ownerOf = (raw: string, session: Session) => {
    if (raw === "me") return session.owner;
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n <= 0) throw new WriteError(404, "Page unavailable");
    return n;
  };
  const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
  const named = (email: string) => {
    const p = opts.profile?.(email);
    return p ? { name: p.name, color: p.color } : {};
  };

  /** The share panel for a page: who has access, general access, its links. */
  function panel(req: Request, owner: number, id: string, session: Session) {
    const out = permissions.describe(owner, id, { userId: session.owner, email: session.email });
    const origin = opts.origin(req);
    const at = segment(id);
    const link = out.general.token
      ? origin + "/p/" + out.general.token + (out.general.linkPage === id ? "" : "/" + at)
      : undefined;
    const { token: _token, linkPage: _page, ...general } = out.general;
    // Members open the page at its own address once signed in; the owner's id in it is a number anyone invited already sees.
    return {
      ...out, general: { ...general, link }, pageUrl: origin + "/page/" + owner + "/" + at, ownerId: owner,
      owner: { ...out.owner, ...named(out.owner.email) }, people: out.people.map((p) => ({ ...p, ...named(p.email) })),
    };
  }

  // A projection is reused while a visitor loads its thumbnails; any library change makes a new one.
  const ownerVersion = db.query<{ seq: number }, [number]>("SELECT coalesce(max(seq),0) AS seq FROM changes WHERE owner=?");
  const projections = new Map<string, { version: number; result: ReturnType<typeof projectShare> }>();
  function project(owner: number, target: ShareTarget, notes: boolean) {
    const key = JSON.stringify([owner, target, notes]);
    const version = ownerVersion.get(owner)!.seq;
    let cached = projections.get(key);
    if (cached?.version !== version) {
      cached = { version, result: projectShare(db, owner, target, notes) };
      if (projections.size >= 8) projections.delete(projections.keys().next().value!);
      projections.set(key, cached);
    }
    return cached.result;
  }

  /** A bookmark a page opened by its link shows, as the editor's card: only what the page itself gives its readers. */
  function embedded(owner: number, page: string, link: string, id: string) {
    const item = project(owner, { kind: "page", id: page }, false)?.item(id);
    if (!item) throw new WriteError(404, "Unknown bookmark");
    const { title, text, images, ...rest } = item;
    const files = images.map((hash) => ({ type: "image" as const, url: `/p/${link}/${segment(page)}/blob/${hash}` }));
    return { ...rest, title, text, meta: {}, attachments: files, view: { blocks: [
      ...(title ? [{ kind: "title", text: title }] : []),
      ...(text && text !== title ? [{ kind: "text", content: text }] : []),
      ...(files.length ? [{ kind: "media", items: files.map((f) => ({ type: f.type, src: f.url })) }] : []),
    ] } };
  }

  async function api(req: Request, path: string, session: Session): Promise<Response | undefined> {
    const viewer = { userId: session.owner, email: session.email };
    if (path === "/v1/shared-pages" && req.method === "GET") {
      const origin = opts.origin(req);
      return json(permissions.sharedWith(viewer).map((s) => ({
        ownerId: s.owner, ownerEmail: s.ownerEmail, ownerName: named(s.ownerEmail).name, role: s.role,
        page: { id: s.page.id, title: s.page.title, icon: s.page.icon },
        url: origin + "/page/" + s.owner + "/" + segment(s.page.id),
      })));
    }
    const m = /^\/v1\/page-access\/(me|\d+)\/([^/]+)(?:\/(invite|members|general|reset-link|settings|restore|leave))?$/.exec(path);
    if (m) {
      const owner = ownerOf(m[1]!, session);
      const id = decodeSegment(m[2]!);
      if (!id) throw new WriteError(404, "Page unavailable");
      const action = m[3];
      if (!action && req.method === "GET") return json(panel(req, owner, id, session));
      if (req.method !== "POST" && req.method !== "PATCH") return;
      const body = await opts.body(req);
      if (action === "leave" && req.method === "POST") {
        if (owner === session.owner || !permissions.role(owner, id, viewer)) throw new WriteError(404, "Page unavailable");
        permissions.leave(owner, id, session.email);
        opts.changed?.(owner);
        return new Response(null, { status: 204 });
      }
      if (action === "invite" && req.method === "POST") permissions.invite(owner, id, viewer, body.emails, body.role ?? "edit");
      else if (action === "members" && req.method === "PATCH") permissions.setMember(owner, id, viewer, body.email, body.role);
      else if (action === "general" && req.method === "PATCH") permissions.setGeneral(owner, id, viewer, body);
      else if (action === "reset-link" && req.method === "POST") permissions.resetLink(owner, id, viewer);
      else if (action === "settings" && req.method === "PATCH") permissions.setEditorsCanShare(owner, id, viewer, body.editorsCanShare);
      else if (action === "restore" && req.method === "POST") permissions.restoreSubpage(owner, id, viewer, body.page);
      else return;
      opts.changed?.(owner);
      return json(panel(req, owner, id, session));
    }
    // Publications. The apps reach them as /api/device-sync/shares, with full addresses.
    const app = path === "/api/device-sync/shares" || path.startsWith("/api/device-sync/shares/");
    const at = app ? path.replace("/api/device-sync/", "/v1/") : path;
    const dto = (s: ReturnType<Publications["create"]>) => (app ? { ...s, url: new URL(s.url, opts.origin(req)).href } : s);
    const owner = session.owner;
    if (at === "/v1/shares") {
      if (req.method === "GET") return json(app ? publications.list(owner).map(dto) : { shares: publications.list(owner) });
      if (req.method === "POST") return json(dto(publications.create(owner, await opts.body(req))));
    }
    const id = at.match(/^\/v1\/shares\/([\w-]+)$/)?.[1];
    if (id && req.method === "PATCH") return json(dto(publications.update(owner, id, await opts.body(req))));
    if (id && req.method === "DELETE") {
      publications.revoke(owner, id);
      return new Response(null, { status: 204 });
    }
  }

  /**
   * One page of a shared tree as HTML. `top` is the highest page this reader was given; pages above it are not shown,
   * and `href` gives the address of any page this reader can open.
   */
  function render(req: Request, owner: number, id: string, roleOf: (id: string) => Role | null, top: string, href: (id: string) => string,
    blob?: string, extra?: { app?: string; published?: boolean; index?: boolean; title?: string; description?: string; notes?: boolean }) {
    const role = roleOf(id);
    if (!role) return;
    const pages = permissions.chain(owner, id)!;
    const reach = (target: string) => (roleOf(target) ? href(target) : undefined);
    const projection = projectShare(db, owner, { kind: "page", id }, !!extra?.notes, reach, (d) => opts.sourceRows?.(owner, d) ?? []);
    if (blob) {
      if (!projection?.hashes.has(blob)) throw new WriteError(404, "Image unavailable");
      return browserBlob(req, opts.blobs(owner), blob, true);
    }
    const page = pages[0]!;
    // The way back up, as far as the top page this reader was given and never past a page they can't open.
    const crumbs: SharedCrumb[] = [];
    for (const p of pages.slice(1)) {
      if (!roleOf(p.id)) break;
      crumbs.unshift({ title: p.title, icon: p.icon, href: href(p.id) });
      if (p.id === top) break;
    }
    // A folder is its list of pages; it has no document.
    const data = projection?.data ?? { kind: "page" as const, title: page.title, items: [], markdown: "" };
    return new Response(req.method === "HEAD" ? null : renderSharedPage({
      title: (id === top && extra?.title) || page.title, icon: page.icon, crumbs, data,
      description: (id === top && extra?.description?.trim()) || undefined,
      children: permissions.children(owner, id, roleOf).map((c) => ({ title: c.title, icon: c.icon, href: href(c.id) })),
      base: href(id), canonical: href(id), app: extra?.app, access: extra?.published ? "" : ROLE_LABEL[role], published: extra?.published,
    }), { headers: shareHeaders(undefined, extra?.index) });
  }

  const notice = (status: number, title: string, message: string) => new Response(renderNotice(title, message), { status, headers: shareHeaders() });

  /** /s/<slug>[/page/<page>][/rss.xml|/blob/<hash>]: a publication, which anyone reads. */
  function publication(req: Request, path: string) {
    const sub = /^\/s\/([\w-]+)\/page\/([^/]+)(?:\/blob\/([a-f0-9]{64}))?\/?$/.exec(path);
    const route = sub ? [sub[0], sub[1]] : /^\/s\/([\w-]+)(?:\/(rss\.xml|blob\/([a-f0-9]{64})))?\/?$/.exec(path);
    const share = route && publications.lookup(route[1]!);
    if (!share) throw new WriteError(404, "Share unavailable");
    const base = opts.origin(req) + "/s/" + (share.slug || share.id);
    if (share.kind === "page") {
      if (!sub && route[2] === "rss.xml") throw new WriteError(404, "Feed unavailable");
      // A published page, and with subpages on, the pages under it.
      const top = share.targetId;
      const id = sub ? decodeSegment(sub[2]!) : top;
      if (sub && id === top) throw new WriteError(404, "Page unavailable"); // the published page has one address
      const roleOf = (target: string) => permissions.published(share.owner, top, !!share.subpages, target);
      const href = (target: string) => (target === top ? base : base + "/page/" + segment(target));
      const res = render(req, share.owner, id, roleOf, top, href, sub ? sub[3] : route[3],
        { published: true, index: !!share.indexing, title: share.title, description: share.description, notes: !!share.includeNotes });
      if (!res) throw new WriteError(404, "Page unavailable");
      return res;
    }
    const projection = project(share.owner, shareTarget(share), !!share.includeNotes);
    if (!projection) throw new WriteError(404, "Share unavailable");
    const hash = route[3];
    if (hash) {
      if (!projection.hashes.has(hash)) throw new WriteError(404, "Image unavailable");
      return browserBlob(req, opts.blobs(share.owner), hash, true);
    }
    const data = { ...projection.data, title: share.title || projection.data.title, description: share.description || "" };
    const feed = route[2] === "rss.xml";
    const content = req.method === "HEAD" ? null : feed ? collectionFeed(data, data.description, base) : renderShowcase(data, base);
    return new Response(content, { headers: shareHeaders(feed ? "application/rss+xml; charset=utf-8" : undefined) });
  }

  /** /p/<token>[/<page>][/blob/<hash>]: a page opened by its link. */
  function byLink(req: Request, path: string, session?: Session) {
    const m = /^\/p\/([\w-]{20,64})(?:\/([^/]+))?(?:\/blob\/([a-f0-9]{64}))?\/?$/.exec(path);
    const unavailable = () => notice(404, "This page isn't available", "The link may be wrong, or the page was deleted or isn't shared any more.");
    if (!m) return unavailable();
    const token = m[1]!;
    const row = permissions.openLink(token);
    if (!row) return unavailable();
    if (row === "expired") return notice(410, "This link has expired", "Ask whoever shared it for a new link.");
    const id = m[2] ? decodeSegment(m[2]) : row.page;
    const viewer: Viewer = { link: token, ...(session ? { userId: session.owner, email: session.email } : {}) };
    const base = opts.origin(req) + "/p/" + token;
    const href = (target: string) => base + "/" + segment(target);
    const roleOf = (t: string) => permissions.role(row.owner, t, viewer);
    const role = roleOf(id);
    // A folder or a database has no document to edit.
    if (opts.editor && !m[3] && role && canEdit(role) && !permissions.info(row.owner, id)!.kind) return opts.editor();
    return render(req, row.owner, id, roleOf, row.page, href, m[3], { app: appLink(href(id)) }) ?? unavailable();
  }

  /** /page/<owner>/<page>: a page shared with the signed-in person, by invite or as the owner. */
  function byInvite(req: Request, path: string, session?: Session) {
    const m = /^\/page\/(\d+)\/([^/]+)(?:\/blob\/([a-f0-9]{64}))?\/?$/.exec(path);
    if (!session) return notice(401, "Sign in to open this page", "This page is shared with particular people. Sign in to Bookmarkio on this server with the email it was shared with.");
    const unavailable = () => notice(404, "This page isn't available", "It may have been deleted, or it isn't shared with " + session.email + ".");
    if (!m) return unavailable();
    const owner = Number(m[1]);
    const id = decodeSegment(m[2]!);
    const viewer = { userId: session.owner, email: session.email };
    const pages = Number.isSafeInteger(owner) && id ? permissions.chain(owner, id) : undefined;
    // The highest page on the way up that this person can open is where their breadcrumbs start.
    let top = id;
    for (const p of pages ?? []) {
      if (!permissions.role(owner, p.id, viewer)) break;
      top = p.id;
    }
    const base = opts.origin(req) + "/page/" + owner;
    return (pages && render(req, owner, id, (t) => permissions.role(owner, t, viewer), top, (target) => base + "/" + segment(target), m[3])) ?? unavailable();
  }

  /** The pages a browser opens: undefined when the path isn't one of them. session: whoever the browser is signed in as. */
  function serve(req: Request, path: string, session?: Session) {
    if (path.startsWith("/s/")) return publication(req, path);
    if (path.startsWith("/p/")) return byLink(req, path, session);
    if (path.startsWith("/page/")) return byInvite(req, path, session);
  }

  return { api, serve, embedded };
}
