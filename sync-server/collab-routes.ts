import { canEdit } from "../src/contracts";
import type { Permissions } from "./permissions";
import type { collabService } from "./collab";
import { json, route, UPGRADED, type ReadBody, type Routes } from "./routes";
import type { Users } from "./users";
import { WriteError } from "./writes";

/** The page a collaborative route names: `<page>` in your own library, or `<owner>/<page>` in someone else's. */
export function pageAddress(rest: string, me: number) {
  // "<owner>%2F<page>" (one encoded segment, as y-websocket sends a room name) reads the same as "<owner>/<page>".
  const parts = rest.split("/").flatMap((p) => { try { return decodeURIComponent(p).split("/"); } catch { return [""]; } });
  const [owner, page] = parts.length === 2 ? [parts[0] === "me" ? me : Number(parts[0]), parts[1]!] : [me, parts[0]!];
  if (parts.length > 2 || !Number.isSafeInteger(owner) || !page || page.length > 8192 || page.includes("\0"))
    throw new WriteError(400, "Invalid page address");
  return { owner, page };
}

/**
 * Live page documents: a y-websocket socket per page, the background HTTP exchange apps use while a page isn't open,
 * and a page's markdown. Each asks permissions.ts who may open the page.
 */
export function collabRoutes(deps: {
  collab: ReturnType<typeof collabService>; users: Users; permissions: Permissions; body: ReadBody;
  legacyText(owner: number, page: string): string | undefined;
}): Routes {
  const { collab, users, body } = deps;
  function open(address: string, me: number) {
    const { owner, page } = pageAddress(address, me);
    const role = deps.permissions.roleOf(me, owner, page);
    if (!role) throw new WriteError(404, "Page unavailable");
    return { owner, page, role };
  }
  return async ({ req, path, owner: me, key, server }) => {
    const live = route(path, "collab/(.+)");
    if (live) {
      if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") throw new WriteError(426, "Connect with a WebSocket");
      const { owner, page, role } = open(live[1]!, me);
      const { id, name, color } = users.profile(me);
      if (server.upgrade(req, { data: collab.socketData(owner, page, me, key, { id, name, color }, !canEdit(role)) })) return UPGRADED;
      throw new WriteError(400, "WebSocket upgrade failed");
    }
    const sync = route(path, "docs/(.+)/sync");
    if (sync && req.method === "POST") {
      const { owner, page, role } = open(sync[1]!, me);
      return json(collab.sync(owner, page, await body(req), canEdit(role)));
    }
    const markdown = route(path, "docs/(.+)/markdown");
    if (markdown && req.method === "GET") {
      const { owner, page } = open(markdown[1]!, me);
      return json({ markdown: collab.markdown(owner, page) ?? deps.legacyText(owner, page) ?? "" });
    }
  };
}
