import type { Database } from "bun:sqlite";
import { browserBlob } from "./blobs";
import { RANK, type PageAccess, type Role, type Viewer } from "./page-access";
import { projectShare } from "./public-data";
import { renderNotice, renderSharedPage, type SharedCrumb } from "./showcase";
import { WriteError } from "./writes";

type Session = { owner: number; email: string };
type Body = (req: Request) => Promise<Record<string, unknown>>;

/** A page id as one path segment; parentheses too, as a page's address also goes into a markdown link. */
export const segment = (id: string) => encodeURIComponent(id).replace(/[()']/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const decodeSegment = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return "";
  }
};

export const htmlHeaders = (index = false) => ({
  "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY",
  ...(index ? {} : { "X-Robots-Tag": "noindex, nofollow" }),
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  "Content-Type": "text/html; charset=utf-8",
});
const ACCESS: Record<Role, string> = { full: "Full access", edit: "Can edit", comment: "Can comment", view: "View only" };

/**
 * Sharing routes: the share panel's API for signed-in people, and the pages a link or an invite opens in a browser.
 * Every read goes through access.role, so a link or an invite reaches only the pages it was given.
 */
type Profile = { id: string; name: string; color: string };
export function pageSharing(db: Database, access: PageAccess, opts: {
  blobs: (owner: number) => string; origin: (req: Request) => string; body: Body;
  /** The account behind an email, for names and colours in the panel. */
  profile?: (email: string) => Profile | undefined;
  /** Called after a change to who can open an owner's pages. */
  changed?: (owner: number) => void;
}) {
  const ownerOf = (raw: string, session: Session) => {
    if (raw === "me") return session.owner;
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n <= 0) throw new WriteError(404, "Page unavailable");
    return n;
  };
  const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { "Cache-Control": "no-store" } });

  /** The share panel for a page: who has access, general access, its links. */
  function panel(req: Request, owner: number, id: string, session: Session) {
    const viewer = { userId: session.owner, email: session.email };
    const out = access.describe(owner, id, viewer);
    const origin = opts.origin(req);
    const at = segment(id);
    const link = out.general.token
      ? origin + "/p/" + out.general.token + (out.general.linkPage === id ? "" : "/" + at)
      : undefined;
    const { token: _token, linkPage: _page, ...general } = out.general;
    const named = (email: string) => {
      const p = opts.profile?.(email);
      return p ? { name: p.name, color: p.color } : {};
    };
    // Members open the page at its own address once signed in; the owner's id in it is a number anyone invited already sees.
    return {
      ...out, general: { ...general, link }, pageUrl: origin + "/page/" + owner + "/" + at, ownerId: owner,
      owner: { ...out.owner, ...named(out.owner.email) }, people: out.people.map((p) => ({ ...p, ...named(p.email) })),
    };
  }

  async function api(req: Request, path: string, session: Session): Promise<Response | undefined> {
    const viewer = { userId: session.owner, email: session.email };
    if (path === "/v1/shared-pages" && req.method === "GET") {
      const origin = opts.origin(req);
      return json(access.sharedWith(viewer).map((s) => ({
        ownerId: s.owner, ownerEmail: s.ownerEmail, role: s.role,
        page: { id: s.page.id, title: s.page.title, icon: s.page.icon },
        url: origin + "/page/" + s.owner + "/" + segment(s.page.id),
      })));
    }
    const m = /^\/v1\/page-access\/(me|\d+)\/([^/]+)(?:\/(invite|members|general|reset-link|settings|restore))?$/.exec(path);
    if (!m) return;
    const owner = ownerOf(m[1]!, session);
    const id = decodeSegment(m[2]!);
    if (!id) throw new WriteError(404, "Page unavailable");
    const action = m[3];
    if (!action && req.method === "GET") return json(panel(req, owner, id, session));
    if (req.method === "GET") return;
    const body = await opts.body(req);
    if (action === "invite" && req.method === "POST") access.invite(owner, id, viewer, body.emails, body.role ?? "edit");
    else if (action === "members" && req.method === "PATCH") access.setMember(owner, id, viewer, body.email, body.role);
    else if (action === "general" && req.method === "PATCH") access.setGeneral(owner, id, viewer, body);
    else if (action === "reset-link" && req.method === "POST") access.resetLink(owner, id, viewer);
    else if (action === "settings" && req.method === "PATCH") access.setEditorsCanShare(owner, id, viewer, body.editorsCanShare);
    else if (action === "restore" && req.method === "POST") access.restoreSubpage(owner, id, viewer, body.page);
    else return;
    opts.changed?.(owner);
    return json(panel(req, owner, id, session));
  }

  /**
   * One page of a shared tree as HTML. `top` is the highest page this reader was given; pages above it are not shown,
   * and `href` gives the address of any page this reader can open.
   */
  function render(req: Request, owner: number, id: string, roleOf: (id: string) => Role | null, top: string, href: (id: string) => string,
    blob?: string, extra?: { published?: boolean; title?: string; description?: string; notes?: boolean }) {
    const role = roleOf(id);
    if (!role) return;
    const pages = access.chain(owner, id)!;
    const reach = (target: string) => (roleOf(target) ? href(target) : undefined);
    const projection = projectShare(db, owner, { kind: "page", id }, !!extra?.notes, reach);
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
      children: access.children(owner, id, roleOf).map((c) => ({ title: c.title, icon: c.icon, href: href(c.id) })),
      base: href(id), canonical: href(id), access: extra?.published ? "" : ACCESS[role], published: extra?.published,
    }), { headers: htmlHeaders() });
  }

  const notice = (status: number, title: string, message: string) => new Response(renderNotice(title, message), { status, headers: htmlHeaders() });

  /** /p/<token>[/<page>][/blob/<hash>]: a page opened by its link. */
  function byLink(req: Request, path: string, session?: Session) {
    const m = /^\/p\/([\w-]{20,64})(?:\/([^/]+))?(?:\/blob\/([a-f0-9]{64}))?\/?$/.exec(path);
    if (!m) return;
    const row = access.byToken(m[1]!);
    const unavailable = () => notice(404, "This page isn't available", "The link may be wrong, or the page was deleted or isn't shared any more.");
    if (!row) return unavailable();
    if (row.audience !== "link") return unavailable();
    if (row.expiresAt !== null && row.expiresAt <= Date.now()) return notice(410, "This link has expired", "Ask whoever shared it for a new link.");
    const id = m[2] ? decodeSegment(m[2]) : row.page;
    const viewer: Viewer = { link: row.token, ...(session ? { userId: session.owner, email: session.email } : {}) };
    const base = opts.origin(req) + "/p/" + row.token;
    const href = (target: string) => base + "/" + segment(target);
    return render(req, row.owner, id, (t) => access.role(row.owner, t, viewer), row.page, href, m[3]) ?? unavailable();
  }

  /** /page/<owner>/<page>: a page shared with the signed-in person, by invite or as the owner. */
  function byInvite(req: Request, path: string, session?: Session) {
    const m = /^\/page\/(\d+)\/([^/]+)(?:\/blob\/([a-f0-9]{64}))?\/?$/.exec(path);
    if (!m) return;
    if (!session) return notice(401, "Sign in to open this page", "This page is shared with particular people. Sign in to Bookmarkio on this server with the email it was shared with.");
    const owner = Number(m[1]);
    const id = decodeSegment(m[2]!);
    const viewer = { userId: session.owner, email: session.email };
    const pages = Number.isSafeInteger(owner) && id ? access.chain(owner, id) : undefined;
    // The highest page on the way up that this person can open is where their breadcrumbs start.
    let top = id;
    for (const p of pages ?? []) {
      if (!access.role(owner, p.id, viewer)) break;
      top = p.id;
    }
    const base = opts.origin(req) + "/page/" + owner;
    const res = pages && render(req, owner, id, (t) => access.role(owner, t, viewer), top, (target) => base + "/" + segment(target), m[3]);
    return res ?? notice(404, "This page isn't available", "It may have been deleted, or it isn't shared with " + session.email + ".");
  }

  return { api, byLink, byInvite, render, notice, rank: RANK };
}
