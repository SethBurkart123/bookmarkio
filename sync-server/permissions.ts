import type { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { ROLE_RANK as RANK, SHARE_ROLES, type ShareRole as Role } from "../src/contracts";
import { WriteError } from "./writes";

/**
 * Who may open a page, and how: the one place the sync server decides it. The share panel's routes, the pages a link
 * or an invite opens, published pages and every live-document route ask here.
 *
 * Every page lives in its owner's library. Its owner always has full access. Others get access in two ways:
 * - People: an email is invited to a page with a role. The invite reaches every page under it, until a
 *   subpage sets that person's role itself ("none" removes them there).
 * - General access: a page is open to invited people only, or to anyone with its link, who can view or edit.
 *   The nearest page up the parent chain that sets general access decides it for everything below.
 *
 * Nothing private is shared: a page that is private, or sits under a private page, is its owner's alone.
 */
export type { Role };
export type Grant = Role | "none";
export type Audience = "invited" | "link";
export type Viewer = { userId?: number; email?: string; link?: string };
export type PageInfo = { id: string; title: string; icon?: string; kind?: string; parentId?: string; private: boolean };

const ROLES = new Set<Grant>([...SHARE_ROLES, "none"]);
/** The roles the share panel offers when inviting: comment reads like view until pages have comments, so it isn't offered. */
const OFFERED: Role[] = ["full", "edit", "view"];
const LINK_ROLES = new Set<Role>(["edit", "view"]);
const best = (a: Role | null, b: Role | null) => (!a ? b : !b ? a : RANK[a] >= RANK[b] ? a : b);
const DAY = 86_400_000;
export const EXPIRY: Record<string, number> = { "1d": DAY, "7d": 7 * DAY, "30d": 30 * DAY };

type MemberRow = { owner: number; page: string; email: string; role: Grant; invitedBy: number; createdAt: number };
type GeneralRow = { owner: number; page: string; audience: Audience; role: Role; token: string; expiresAt: number | null; updatedAt: number };
type SettingRow = { owner: number; page: string; editorsCanShare: number };

const emailPattern = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
export function normalEmail(value: unknown) {
  if (typeof value !== "string") return;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && emailPattern.test(email) ? email : undefined;
}

export function permissions(db: Database) {
  // The first multi-user build kept members by user id in page_members; they become email grants here.
  db.transaction(() => {
    if (!db.query("SELECT 1 FROM pragma_table_info('page_members') WHERE name='user'").get()) return;
    db.exec(`CREATE TABLE IF NOT EXISTS page_grants (
      owner INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, page TEXT NOT NULL, email TEXT NOT NULL COLLATE NOCASE,
      role TEXT NOT NULL CHECK (role IN ('full','edit','comment','view','none')), invitedBy INTEGER NOT NULL, createdAt INTEGER NOT NULL,
      PRIMARY KEY (owner, page, email));
      INSERT OR IGNORE INTO page_grants SELECT m.owner, m.page, u.email, m.role, m.owner, m.addedAt FROM page_members m JOIN users u ON u.id=m.user;
      DROP TABLE page_members;`);
  }).immediate();
  db.exec(`
    CREATE TABLE IF NOT EXISTS page_grants (
      owner INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, page TEXT NOT NULL, email TEXT NOT NULL COLLATE NOCASE,
      role TEXT NOT NULL CHECK (role IN ('full','edit','comment','view','none')), invitedBy INTEGER NOT NULL, createdAt INTEGER NOT NULL,
      PRIMARY KEY (owner, page, email));
    CREATE INDEX IF NOT EXISTS page_grants_email ON page_grants(email);
    CREATE TABLE IF NOT EXISTS page_links (
      owner INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, page TEXT NOT NULL,
      audience TEXT NOT NULL CHECK (audience IN ('invited','link')), role TEXT NOT NULL CHECK (role IN ('edit','view')),
      token TEXT NOT NULL UNIQUE, expiresAt INTEGER, updatedAt INTEGER NOT NULL, PRIMARY KEY (owner, page));
    CREATE TABLE IF NOT EXISTS page_share_settings (
      owner INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, page TEXT NOT NULL, editorsCanShare INTEGER NOT NULL,
      PRIMARY KEY (owner, page));
  `);

  const fieldsOf = db.query<{ field: string; value: string }, [number, string]>(
    "SELECT field,value FROM changes WHERE owner=? AND entity='page' AND id=? AND field IN ('$alive','parentId','private','title','icon','kind')",
  );
  const childrenOf = db.query<{ id: string }, [number, string]>(
    `SELECT c.id FROM changes c WHERE c.owner=? AND c.entity='page' AND c.field='parentId' AND c.value=json_quote(?)
      AND EXISTS (SELECT 1 FROM changes a WHERE a.owner=c.owner AND a.entity='page' AND a.id=c.id AND a.field='$alive' AND a.value='true')`,
  );
  const memberRow = db.query<MemberRow, [number, string, string]>("SELECT * FROM page_grants WHERE owner=? AND page=? AND email=?");
  const membersAt = db.query<MemberRow, [number, string]>("SELECT * FROM page_grants WHERE owner=? AND page=? ORDER BY createdAt, email");
  const generalAt = db.query<GeneralRow, [number, string]>("SELECT * FROM page_links WHERE owner=? AND page=?");
  const generalByToken = db.query<GeneralRow, [string]>("SELECT * FROM page_links WHERE token=?");
  const settingAt = db.query<SettingRow, [number, string]>("SELECT * FROM page_share_settings WHERE owner=? AND page=?");
  const userByEmail = db.query<{ id: number; email: string }, [string]>("SELECT id,email FROM users WHERE email=?");
  const userById = db.query<{ id: number; email: string }, [number]>("SELECT id,email FROM users WHERE id=?");

  /** A live page's own fields, or undefined when it is gone or never was. */
  function info(owner: number, id: string): PageInfo | undefined {
    const f: Record<string, unknown> = {};
    for (const row of fieldsOf.all(owner, id)) f[row.field] = JSON.parse(row.value);
    if (f.$alive !== true) return;
    const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
    return { id, title: str(f.title) ?? "", icon: str(f.icon), kind: str(f.kind), parentId: str(f.parentId),
      private: f.private != null && f.private !== false };
  }

  /** The page and its ancestors, nearest first; undefined when the page, or a page on the way up, is gone or the parents loop. */
  function chain(owner: number, id: string): PageInfo[] | undefined {
    const out: PageInfo[] = [];
    const seen = new Set<string>();
    for (let at: string | undefined = id; at; ) {
      if (seen.has(at)) return;
      seen.add(at);
      const page = info(owner, at);
      if (!page) return;
      out.push(page);
      at = page.parentId;
    }
    return out;
  }

  const secret = (pages: PageInfo[]) => pages.some((p) => p.private);
  const now = () => Date.now();
  const expired = (row: GeneralRow) => row.expiresAt !== null && row.expiresAt <= now();

  function memberGrant(owner: number, pages: PageInfo[], email: string) {
    for (const page of pages) {
      const row = memberRow.get(owner, page.id, email);
      if (row) return { role: row.role, from: page, row };
    }
  }
  function generalGrant(owner: number, pages: PageInfo[]) {
    for (const page of pages) {
      const row = generalAt.get(owner, page.id);
      if (row) return { row, from: page };
    }
  }
  function editorsCanShare(owner: number, pages: PageInfo[]) {
    for (const page of pages) {
      const row = settingAt.get(owner, page.id);
      if (row) return { value: !!row.editorsCanShare, from: page };
    }
    return { value: false, from: undefined };
  }

  /** The page a link was made for, "expired", or undefined for a token that opens nothing (wrong, reset or switched off). */
  function openLink(token: string) {
    const row = generalByToken.get(token);
    if (!row || row.audience !== "link") return;
    return expired(row) ? "expired" as const : { owner: row.owner, page: row.page };
  }

  /** What a link opens on a page: its role, or null. A link set on a page reaches the pages under it until one sets its own general access. */
  function linkRole(owner: number, pages: PageInfo[], token: string): Role | null {
    const own = generalByToken.get(token);
    if (!own || own.owner !== owner || own.audience !== "link" || expired(own)) return null;
    if (!pages.some((p) => p.id === own.page)) return null;
    const nearest = generalGrant(owner, pages)!; // own is on the chain, so some page sets it
    if (nearest.row.audience !== "link" || expired(nearest.row)) return null;
    // A page below that sets its own link takes a parent's link no further than either allows: the parent's address
    // never edits where only the page's own address may, and resetting that address can't widen it.
    return nearest.row.token === token || RANK[nearest.row.role] <= RANK[own.role] ? nearest.row.role : own.role;
  }

  /** The role a viewer has on a page, or null. The owner has full access to any live page, private ones included. */
  function role(owner: number, id: string, viewer: Viewer): Role | null {
    const pages = chain(owner, id);
    if (!pages) return null;
    if (viewer.userId === owner) return "full";
    if (secret(pages)) return null;
    let found: Role | null = null;
    const email = viewer.email && normalEmail(viewer.email);
    if (email) {
      const member = memberGrant(owner, pages, email);
      if (member && member.role !== "none") found = member.role;
    }
    return viewer.link ? best(found, linkRole(owner, pages, viewer.link)) : found;
  }

  /** Throws unless the viewer has at least `need` on the page; returns the page chain and role. */
  function require(owner: number, id: string, viewer: Viewer, need: Role) {
    const got = role(owner, id, viewer);
    if (!got || RANK[got] < RANK[need]) throw new WriteError(got ? 403 : 404, got ? "You can't change this page" : "Page unavailable");
    return { pages: chain(owner, id)!, role: got };
  }

  /** The pages under a page that the viewer can open, parents first; each child of a page they can't open is skipped with its subtree. */
  function descendants(owner: number, id: string, viewer: Viewer, limit = 2000) {
    const out: (PageInfo & { role: Role })[] = [];
    const todo = [id];
    for (let at = todo.shift(); at !== undefined && out.length < limit; at = todo.shift()) {
      for (const { id: child } of childrenOf.all(owner, at)) {
        const r = role(owner, child, viewer);
        if (!r) continue;
        out.push({ ...info(owner, child)!, role: r });
        todo.push(child);
      }
    }
    return out;
  }

  /** The pages directly inside this one that the viewer can open, in the owner's order. */
  function children(owner: number, id: string, can: (id: string) => unknown) {
    const pos = db.query<{ value: string }, [number, string]>("SELECT value FROM changes WHERE owner=? AND entity='page' AND id=? AND field='position'");
    return childrenOf.all(owner, id)
      .flatMap(({ id: child }) => (can(child) ? [{ ...info(owner, child)!, position: Number(JSON.parse(pos.get(owner, child)?.value ?? "0")) || 0 }] : []))
      .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  }

  /** Grants and links set on pages under this one, which a change here doesn't reach. */
  function overridesUnder(owner: number, id: string, viewer: Viewer) {
    const out: { page: PageInfo; people: number; general: boolean }[] = [];
    const todo = [id];
    for (let at = todo.shift(); at !== undefined && out.length < 200; at = todo.shift()) {
      for (const { id: child } of childrenOf.all(owner, at)) {
        // A page the viewer can't open (a private one, or one closed to them) is left out with everything under it.
        if (!role(owner, child, { userId: viewer.userId, email: viewer.email })) continue;
        const people = membersAt.all(owner, child).length;
        const general = !!generalAt.get(owner, child);
        if (people || general) out.push({ page: info(owner, child)!, people, general });
        todo.push(child);
      }
    }
    return out;
  }

  const token = () => randomBytes(24).toString("base64url");
  const pageRef = (p: PageInfo) => ({ id: p.id, title: p.title, icon: p.icon });

  /** What the share panel shows for a page, as the viewer sees it. */
  function describe(owner: number, id: string, viewer: Viewer & { userId: number }) {
    const { pages, role: mine } = require(owner, id, viewer, "view");
    const page = pages[0]!;
    const ownerUser = userById.get(owner);
    const canManage = mine === "full";
    const editors = editorsCanShare(owner, pages);
    const canInvite = canManage || (mine === "edit" && editors.value);
    // Everyone with a grant here or above: the nearest grant decides each person's role.
    const people = new Map<string, { email: string; role: Grant; from?: PageInfo; createdAt: number }>();
    for (const p of pages) for (const row of membersAt.all(owner, p.id)) {
      if (!people.has(row.email)) people.set(row.email, { email: row.email, role: row.role, from: p.id === id ? undefined : p, createdAt: row.createdAt });
    }
    const general = generalGrant(owner, pages);
    const link = general?.row;
    const viewerEmail = viewer.email && normalEmail(viewer.email);
    // A page above that this viewer can't open is named only as a page above: no id, title or icon.
    const shown = (p: PageInfo) => (role(owner, p.id, { userId: viewer.userId, email: viewer.email }) ? pageRef(p) : { id: "", title: "" });
    return {
      page: { ...pageRef(page), kind: page.kind, private: secret(pages), privateFrom: pages.find((p) => p.private) && pageRef(pages.find((p) => p.private)!) },
      you: { email: viewerEmail ?? "", role: mine, owner: viewer.userId === owner },
      owner: { email: ownerUser?.email ?? "" },
      canManage,
      canInvite,
      people: [...people.values()]
        .filter((p) => p.role !== "none" || !p.from) // a removal set on a page above doesn't list here
        .filter((p) => p.email !== ownerUser?.email)
        .map((p) => {
          // Set on this page while a page above also names them: this page's role wins here.
          const above = !p.from ? memberGrant(owner, pages.slice(1), p.email) : undefined;
          return {
          email: p.email,
          role: p.role,
          inheritedFrom: p.from && shown(p.from),
          overrides: above && above.role !== "none" ? { ...shown(above.from), role: above.role } : undefined,
          pending: !userByEmail.get(p.email),
          you: p.email === viewerEmail,
          };
        }),
      general: {
        audience: link?.audience ?? "invited",
        role: link?.role ?? "view",
        expiresAt: link?.expiresAt ?? null,
        expired: link ? expired(link) : false,
        inheritedFrom: general && general.from.id !== id ? shown(general.from) : undefined,
        // This page sets its own general access, and has a parent it could follow instead.
        canInherit: general?.from.id === id && pages.length > 1,
        // Only people who can see the link's setting get its address.
        // The address of a link set on a page above opens that page too, so it goes only to someone who can open
        // that page without the link: never to a person invited to this page alone.
        token: link && link.audience === "link" && (canManage || !expired(link)) && role(owner, general!.from.id, { userId: viewer.userId, email: viewer.email }) ? link.token : undefined,
        linkPage: general?.from.id,
      },
      editorsCanShare: { value: editors.value, inheritedFrom: editors.from && editors.from.id !== id ? shown(editors.from) : undefined },
      overrides: canManage ? overridesUnder(owner, id, viewer).map((o) => ({ page: pageRef(o.page), people: o.people, general: o.general })) : [],
      grantable: canInvite && !secret(pages) ? OFFERED.filter((r) => RANK[r] <= RANK[mine]) : [],
    };
  }

  /**
   * Whether a page is part of a publication of `top`: the published page itself (a database with its page rows, a folder
   * with the pages in it), and with subpages on, any page under it.
   * Readers see it as anyone would, through no one's grant, so nothing private is ever published.
   */
  function published(owner: number, top: string, subpages: boolean, id: string): Role | null {
    const pages = chain(owner, id);
    if (!pages || secret(pages)) return null;
    // A published database's page rows are part of it, as its bookmark rows are, and a folder is its pages: with or without subpages.
    const row = pages[1]?.id === top && (pages[1].kind === "database" || pages[1].kind === "folder");
    if (id !== top && !row && !(subpages && pages.some((p) => p.id === top))) return null;
    return "view";
  }

  /**
   * The role an account, a link or both have on a page: what every live-document route asks. The owner has full access
   * to their own pages, including one not synced yet, which is theirs to start.
   */
  function roleOf(user: number | undefined, owner: number, id: string, link?: string): Role | null {
    if (user === owner) return "full";
    return role(owner, id, { userId: user, email: user === undefined ? undefined : userById.get(user)?.email, link });
  }

  function shareable(pages: PageInfo[]) {
    const hidden = pages.find((p) => p.private);
    if (hidden) throw new WriteError(409, hidden.id === pages[0]!.id ? "Private pages can't be shared" : "Pages in a private folder can't be shared");
  }

  const inviteTx = db.transaction((owner: number, id: string, viewer: Viewer & { userId: number }, emails: string[], role: Grant) => {
    const { pages, role: mine } = require(owner, id, viewer, "view");
    shareable(pages);
    const editors = editorsCanShare(owner, pages).value;
    if (mine !== "full" && !(mine === "edit" && editors)) throw new WriteError(403, "Only people with full access can share this page");
    if (!ROLES.has(role) || role === "none") throw new WriteError(400, "Invalid role");
    if (RANK[role as Role] > RANK[mine]) throw new WriteError(403, "You can't give more access than you have");
    const ownerEmail = userById.get(owner)?.email;
    const added: string[] = [];
    for (const email of emails) {
      if (email === ownerEmail) continue;
      const prior = memberGrant(owner, pages, email);
      // Inviting someone who already has at least this role changes nothing.
      if (prior && prior.role !== "none" && RANK[prior.role] >= RANK[role as Role]) continue;
      db.query("INSERT INTO page_grants(owner,page,email,role,invitedBy,createdAt) VALUES(?,?,?,?,?,?) ON CONFLICT(owner,page,email) DO UPDATE SET role=excluded.role")
        .run(owner, id, email, role, viewer.userId, now());
      added.push(email);
    }
    return added;
  });

  function invite(owner: number, id: string, viewer: Viewer & { userId: number }, input: unknown, role: unknown) {
    const list = (Array.isArray(input) ? input : typeof input === "string" ? input.split(/[,;\s]+/) : []).filter((e) => e !== "");
    if (!list.length) throw new WriteError(400, "Enter an email");
    if (list.length > 50) throw new WriteError(400, "Invite up to 50 people at a time");
    const emails = list.map((e) => normalEmail(e) ?? (() => { throw new WriteError(400, `“${String(e).slice(0, 80)}” isn't an email`); })());
    return inviteTx(owner, id, viewer, [...new Set(emails)], role as Grant);
  }

  /** Sets one person's role on this page; "remove" takes them off it (and, when a page above grants them access, blocks it here). */
  const setMember = db.transaction((owner: number, id: string, viewer: Viewer & { userId: number }, emailInput: unknown, next: unknown) => {
    const { pages } = require(owner, id, viewer, "full");
    shareable(pages);
    const email = normalEmail(emailInput);
    if (!email) throw new WriteError(400, "Invalid email");
    if (email === userById.get(owner)?.email) throw new WriteError(400, "The owner always has full access");
    const above = memberGrant(owner, pages.slice(1), email);
    if (next === "remove" || next === "none") {
      if (above && above.role !== "none") db.query("INSERT INTO page_grants(owner,page,email,role,invitedBy,createdAt) VALUES(?,?,?,'none',?,?) ON CONFLICT(owner,page,email) DO UPDATE SET role='none'")
        .run(owner, id, email, viewer.userId, now());
      else db.query("DELETE FROM page_grants WHERE owner=? AND page=? AND email=?").run(owner, id, email);
      return;
    }
    if (next === "inherit") {
      db.query("DELETE FROM page_grants WHERE owner=? AND page=? AND email=?").run(owner, id, email);
      return;
    }
    if (!ROLES.has(next as Grant)) throw new WriteError(400, "Invalid role");
    db.query("INSERT INTO page_grants(owner,page,email,role,invitedBy,createdAt) VALUES(?,?,?,?,?,?) ON CONFLICT(owner,page,email) DO UPDATE SET role=excluded.role")
      .run(owner, id, email, next as string, viewer.userId, now());
  });

  /** Changes general access on this page, starting from what it inherits; `inherit: true` drops this page's own setting. */
  const setGeneral = db.transaction((owner: number, id: string, viewer: Viewer & { userId: number }, body: Record<string, unknown>) => {
    const { pages } = require(owner, id, viewer, "full");
    if (body.inherit === true) {
      if (pages.length < 2) throw new WriteError(400, "A top-level page has nothing to inherit");
      db.query("DELETE FROM page_links WHERE owner=? AND page=?").run(owner, id);
      return;
    }
    shareable(pages);
    const current = generalGrant(owner, pages)?.row;
    const audience = body.audience ?? current?.audience ?? "invited";
    const role = body.role ?? current?.role ?? "view";
    let expiresAt = current?.expiresAt ?? null;
    if (body.expires !== undefined) {
      if (body.expires === null || body.expires === "never") expiresAt = null;
      else if (typeof body.expires === "string" && EXPIRY[body.expires]) expiresAt = now() + EXPIRY[body.expires]!;
      else throw new WriteError(400, "Invalid expiry");
    }
    if (audience !== "invited" && audience !== "link") throw new WriteError(400, "Invalid general access");
    if (!LINK_ROLES.has(role as Role)) throw new WriteError(400, "A link can view or edit");
    // Turning a link on again starts its expiry over only when asked; an expired link stays expired.
    const own = generalAt.get(owner, id);
    db.query(`INSERT INTO page_links(owner,page,audience,role,token,expiresAt,updatedAt) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(owner,page) DO UPDATE SET audience=excluded.audience, role=excluded.role, expiresAt=excluded.expiresAt, updatedAt=excluded.updatedAt`)
      .run(owner, id, audience as string, role as string, own?.token ?? token(), expiresAt, now());
  });

  /** A new address for the link that opens this page; the old one stops working at once. */
  const resetLink = db.transaction((owner: number, id: string, viewer: Viewer & { userId: number }) => {
    const { pages } = require(owner, id, viewer, "full");
    const found = generalGrant(owner, pages);
    if (!found || found.row.audience !== "link") throw new WriteError(409, "This page has no public link");
    // Only the page that owns the link can reset it, so a subpage can't cut off its parent's link.
    if (found.from.id !== id) throw new WriteError(409, `Reset the link on “${found.from.title || "Untitled"}”, where it's set`);
    db.query("UPDATE page_links SET token=?, updatedAt=? WHERE owner=? AND page=?").run(token(), now(), owner, id);
  });

  const setEditorsCanShare = db.transaction((owner: number, id: string, viewer: Viewer & { userId: number }, value: unknown) => {
    require(owner, id, viewer, "full");
    if (value === null) db.query("DELETE FROM page_share_settings WHERE owner=? AND page=?").run(owner, id);
    else if (typeof value !== "boolean") throw new WriteError(400, "Invalid setting");
    else db.query("INSERT INTO page_share_settings VALUES(?,?,?) ON CONFLICT(owner,page) DO UPDATE SET editorsCanShare=excluded.editorsCanShare").run(owner, id, Number(value));
  });

  /** Clears every grant and link set on a page under this one, so all of it follows this page again. */
  const restoreSubpage = db.transaction((owner: number, id: string, viewer: Viewer & { userId: number }, sub: unknown) => {
    require(owner, id, viewer, "full");
    if (typeof sub !== "string" || !chain(owner, sub)?.some((p) => p.id === id) || sub === id) throw new WriteError(404, "Subpage unavailable");
    // Clearing a subpage's own settings can hand back access it took away, so it takes full access to that page too.
    if (role(owner, sub, viewer) !== "full") throw new WriteError(404, "Subpage unavailable");
    db.query("DELETE FROM page_grants WHERE owner=? AND page=?").run(owner, sub);
    db.query("DELETE FROM page_links WHERE owner=? AND page=?").run(owner, sub);
    db.query("DELETE FROM page_share_settings WHERE owner=? AND page=?").run(owner, sub);
  });

  /** Pages shared with this email, as their topmost shared page in each owner's tree: what "Shared with you" lists. */
  function sharedWith(viewer: Viewer & { userId: number; email: string }) {
    const email = normalEmail(viewer.email)!;
    const rows = db.query<{ owner: number; page: string }, [string, number]>(
      "SELECT owner,page FROM page_grants WHERE email=? AND role<>'none' AND owner<>? ORDER BY createdAt DESC",
    ).all(email, viewer.userId);
    const out: { owner: number; ownerEmail: string; page: PageInfo; role: Role }[] = [];
    const listed = new Set<string>();
    for (const { owner, page } of rows) {
      const pages = chain(owner, page);
      if (!pages) continue;
      // List the highest page on the way up that this person can open, once.
      // Walk up only while each page is open to them: a page in between that isn't keeps this one listed on its own.
      let top: PageInfo | undefined;
      for (const p of pages) {
        if (!role(owner, p.id, viewer)) break;
        top = p;
      }
      if (!top) continue;
      const key = owner + ":" + top.id;
      if (listed.has(key)) continue;
      listed.add(key);
      out.push({ owner, ownerEmail: userById.get(owner)?.email ?? "", page: top, role: role(owner, top.id, viewer)! });
    }
    return out;
  }

  /** Someone takes themselves off a page: their grant here goes, and an invite from above is blocked here. */
  const leave = db.transaction((owner: number, id: string, emailInput: string) => {
    const pages = chain(owner, id);
    const email = normalEmail(emailInput);
    if (!pages || !email) throw new WriteError(404, "Page unavailable");
    const above = memberGrant(owner, pages.slice(1), email);
    if (above && above.role !== "none") db.query("INSERT INTO page_grants(owner,page,email,role,invitedBy,createdAt) VALUES(?,?,?,'none',?,?) ON CONFLICT(owner,page,email) DO UPDATE SET role='none'").run(owner, id, email, owner, now());
    else db.query("DELETE FROM page_grants WHERE owner=? AND page=? AND email=?").run(owner, id, email);
  });

  /** An account going away: everything it shared, and every invite to its email. Call it while the account still exists. */
  function forgetOwner(owner: number, email = userById.get(owner)?.email ?? "") {
    for (const table of ["page_grants", "page_links", "page_share_settings"]) db.query(`DELETE FROM ${table} WHERE owner=?`).run(owner);
    if (email) db.query("DELETE FROM page_grants WHERE email=?").run(email);
  }

  /** Forget everything set on pages that no longer exist. */
  function forgetPage(owner: number, id: string) {
    for (const table of ["page_grants", "page_links", "page_share_settings"]) db.query(`DELETE FROM ${table} WHERE owner=? AND page=?`).run(owner, id);
  }


  return { leave, forgetOwner, info, chain, children, role, roleOf, published, require, describe, invite, setMember, setGeneral, resetLink,
    setEditorsCanShare, restoreSubpage, sharedWith, descendants, forgetPage, openLink };
}
export type Permissions = ReturnType<typeof permissions>;
