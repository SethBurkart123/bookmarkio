import type { Database } from "bun:sqlite";
import { WriteError } from "./writes";
import type { Users } from "./users";

export type PageRole = "edit" | "comment" | "view";
const RANK: Record<PageRole, number> = { view: 1, comment: 2, edit: 3 };
export const canEdit = (role: PageRole | null | undefined) => role === "edit";

/**
 * Who may open a page's document. Every collaborative route asks this one function, so sharing rules (members,
 * inherited access, links) change here and nowhere else. Pages live in their owner's library; members are other
 * people on this server whom the owner added to one page.
 */
export function pageAccessStore(db: Database, users: Users) {
  db.exec(`CREATE TABLE IF NOT EXISTS page_members (owner INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, page TEXT NOT NULL,
    user INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, role TEXT NOT NULL, addedAt INTEGER NOT NULL, PRIMARY KEY(owner,page,user));
    CREATE INDEX IF NOT EXISTS page_members_user ON page_members(user)`);
  const alive = db.query<{ value: string }, [number, string]>("SELECT value FROM changes WHERE owner=? AND entity='page' AND id=? AND field='$alive'");
  const member = db.query<{ role: PageRole }, [number, string, number]>("SELECT role FROM page_members WHERE owner=? AND page=? AND user=?");
  const exists = (owner: number, page: string) => alive.get(owner, page)?.value === "true";

  /** The strongest role user has on owner's page, or null. A page not yet synced is its owner's to start. */
  function pageAccess(user: number, owner: number, page: string): PageRole | null {
    if (user === owner) return "edit";
    if (!exists(owner, page)) return null;
    return member.get(owner, page, user)?.role ?? null;
  }

  function requireOwner(user: number, owner: number, page: string) {
    if (user !== owner || !exists(owner, page)) throw new WriteError(404, "Page unavailable");
  }

  return {
    pageAccess,
    exists,
    members(user: number, owner: number, page: string) {
      requireOwner(user, owner, page);
      return db
        .query<{ user: number; role: PageRole; addedAt: number }, [number, string]>("SELECT user,role,addedAt FROM page_members WHERE owner=? AND page=? ORDER BY addedAt")
        .all(owner, page)
        .map((m) => ({ ...users.profile(m.user), role: m.role, addedAt: m.addedAt }));
    },
    addMember(user: number, owner: number, page: string, data: { email?: unknown; role?: unknown }) {
      requireOwner(user, owner, page);
      const role = (data.role ?? "edit") as PageRole;
      if (!(role in RANK)) throw new WriteError(400, "A role is edit, comment or view");
      if (typeof data.email !== "string") throw new WriteError(400, "Enter the email of someone on this server");
      const person = users.lookup(data.email);
      if (!person) throw new WriteError(404, "Nobody on this server uses that email");
      if (Number(person.id) === owner) throw new WriteError(400, "You already own this page");
      db.query("INSERT INTO page_members VALUES (?,?,?,?,?) ON CONFLICT(owner,page,user) DO UPDATE SET role=excluded.role").run(owner, page, Number(person.id), role, Date.now());
      return { ...person, role };
    },
    removeMember(user: number, owner: number, page: string, member: number) {
      if (user !== member) requireOwner(user, owner, page); // anyone may leave a page they were added to
      db.query("DELETE FROM page_members WHERE owner=? AND page=? AND user=?").run(owner, page, member);
    },
    /** Pages other people have added this user to. */
    sharedWith(user: number) {
      return db
        .query<{ owner: number; page: string; role: PageRole }, [number]>("SELECT owner,page,role FROM page_members WHERE user=? ORDER BY addedAt DESC")
        .all(user)
        .filter((m) => exists(m.owner, m.page));
    },
    forget(owner: number) {
      db.query("DELETE FROM page_members WHERE owner=? OR user=?").run(owner, owner);
    },
  };
}
export type PageAccess = ReturnType<typeof pageAccessStore>;
export const stronger = (a: PageRole | null, b: PageRole | null) => (!a ? b : !b ? a : RANK[a] >= RANK[b] ? a : b);
