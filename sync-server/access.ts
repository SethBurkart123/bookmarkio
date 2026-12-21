import type { Database } from "bun:sqlite";
import { WriteError } from "./writes";
import type { Users } from "./users";
import { pageAccess as sharingStore, RANK, type Role } from "./page-access";

/** full also manages sharing; comment reads and comments; view reads. */
export type PageRole = Role;
export const canEdit = (role: PageRole | null | undefined) => role === "edit" || role === "full";

/**
 * Who may open a page's document. Every collaborative route asks this one function, so sharing rules change in
 * page-access.ts and nowhere else: invites by email that pass down to subpages, general access by link, expiry.
 */
export function pageAccessStore(db: Database, users: Users) {
  const sharing = sharingStore(db);
  const alive = db.query<{ value: string }, [number, string]>("SELECT value FROM changes WHERE owner=? AND entity='page' AND id=? AND field='$alive'");
  const exists = (owner: number, page: string) => alive.get(owner, page)?.value === "true";
  const viewer = (user: number, link?: string | null) => ({ userId: user, email: users.profile(user).email, link: link ?? undefined });
  const emailOf = (user: number) => db.query<{ email: string }, [number]>("SELECT email FROM users WHERE id=?").get(user)?.email ?? "";

  /** The strongest role user has on owner's page, or null. A page not yet synced is its owner's to start. */
  function pageAccess(user: number, owner: number, page: string, link?: string | null): PageRole | null {
    if (user === owner) return "full";
    return sharing.role(owner, page, viewer(user, link));
  }

  return {
    sharing,
    viewer,
    pageAccess,
    exists,
    /** The people invited to this page itself (not those a parent page invited). */
    members(user: number, owner: number, page: string) {
      const panel = sharing.describe(owner, page, viewer(user));
      if (!panel.canManage) throw new WriteError(404, "Page unavailable");
      return panel.people.filter((p) => !p.inheritedFrom && p.role !== "none").map((p) => {
        const person = users.lookup(p.email);
        return { ...(person ?? { id: "", email: p.email, name: p.email, color: "" }), role: p.role, pending: p.pending };
      });
    },
    addMember(user: number, owner: number, page: string, data: { email?: unknown; role?: unknown }) {
      const role = data.role ?? "edit";
      if (typeof role !== "string" || !(role in RANK)) throw new WriteError(400, "A role is full, edit, comment or view");
      // This route sets the person's role here, up or down, as it always has; the Share panel's invite only adds.
      sharing.setMember(owner, page, viewer(user), data.email, role);
      const person = typeof data.email === "string" ? users.lookup(data.email) : undefined;
      return { ...(person ?? { id: "", email: String(data.email).trim().toLowerCase(), name: "", color: "" }), role };
    },
    removeMember(user: number, owner: number, page: string, member: number) {
      const email = users.profile(member).email;
      // Anyone may leave a page; only someone with full access removes others.
      if (user === member) sharing.leave(owner, page, email);
      else sharing.setMember(owner, page, viewer(user), email, "remove");
    },
    /** The top page of each tree other people shared with this user. */
    sharedWith(user: number) {
      const v = viewer(user);
      return sharing.sharedWith({ ...v, email: v.email }).map((s) => ({ owner: s.owner, page: s.page.id, role: s.role }));
    },
    /** An account is going away: what it shared, and every invite to its email. Call it while the account still exists. */
    forget(owner: number, email = emailOf(owner)) {
      sharing.forgetOwner(owner, email);
    },
    emailOf,
  };
}
export type PageAccess = ReturnType<typeof pageAccessStore>;
export const stronger = (a: PageRole | null, b: PageRole | null) => (!a ? b : !b ? a : RANK[a] >= RANK[b] ? a : b);
