import type { PageAccess } from "./access";
import type { collabService } from "./collab";
import type { createLibrary } from "./library";
import { done, json, route, type ReadBody, type Routes } from "./routes";
import type { Users } from "./users";
import { WriteError } from "./writes";

/**
 * Page members: other people on this server whom an owner added to one page (and leaving one of theirs, as
 * <owner>/<page>), and the pages shared with you. Kept apart so page sharing can replace these routes in one place.
 */
export function memberRoutes(deps: {
  access: PageAccess; users: Users; collab: ReturnType<typeof collabService>; library: ReturnType<typeof createLibrary>; body: ReadBody;
}): Routes {
  const { access, collab } = deps;
  return async ({ req, path, owner: me }) => {
    const members = route(path, "pages/(?:(\\d+)/)?([^/]+)/members(?:/(\\d+))?");
    if (members) {
      let page = "";
      try { page = decodeURIComponent(members[2]!); } catch { throw new WriteError(400, "Invalid page ID"); }
      const owner = members[1] ? Number(members[1]) : me;
      const member = members[3] && Number(members[3]);
      if (req.method === "GET" && !member) return json(access.members(me, owner, page));
      if (req.method === "POST" && !member) {
        const added = access.addMember(me, owner, page, await deps.body(req));
        collab.revoke(owner, page, Number(added.id)); // an open socket reconnects with the new role
        return json(added);
      }
      if (req.method === "DELETE" && member) {
        access.removeMember(me, owner, page, member);
        collab.revoke(owner, page, member);
        return done();
      }
    }
    if ((route(path, "shared") || path === "/api/device-sync/shared") && req.method === "GET")
      return json(access.sharedWith(me).map((m) => ({
        owner: deps.users.profile(m.owner), page: m.page, role: m.role,
        title: deps.library.document(m.owner, "page", m.page)?.summary.title ?? "",
      })));
  };
}
