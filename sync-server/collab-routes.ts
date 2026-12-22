import { canEdit } from "../src/contracts";
import type { PageInfo, Permissions } from "./permissions";
import type { collabService } from "./collab";
import { json, route, UPGRADED, type Anyone, type ReadBody, type Routes } from "./routes";
import { decodeSegment, segment } from "./share-routes";
import { PERSON_COLORS, type Users } from "./users";
import { browserOrigin } from "./web";
import { WriteError } from "./writes";

/** The routes a page's link opens, signed in or not: the token in the address says which page and how. No other route takes one. */
export const byLink = (path: string) => !!route(path, "(?:links|(?:collab|docs)/link)(?:/|%2F).+");

/** Someone without an account: named here, never by what they send. */
const guest = () => ({ id: "guest", name: "Guest", color: PERSON_COLORS[Math.floor(Math.random() * PERSON_COLORS.length)]! });

/**
 * Live page documents: a y-websocket socket per page, the background HTTP exchange apps use while a page isn't open,
 * a page's markdown, and what a link opens. Each asks permissions.ts who may open the page.
 */
export function collabRoutes(deps: {
  collab: ReturnType<typeof collabService>; users: Users; permissions: Permissions; body: ReadBody;
  legacyText(owner: number, page: string): string | undefined;
  embedded(owner: number, page: string, link: string, bookmark: string): unknown;
}): Routes<Anyone> {
  const { collab, users, permissions, body } = deps;

  /** The page a route names: `<page>` in your own library, `<owner>/<page>` in someone else's, or `link/<token>[/<page>]` by a link. */
  function pageAddress(rest: string, me?: number): { owner: number; page: string; link?: string } {
    // "<owner>%2F<page>" (one encoded segment, as y-websocket sends a room name) reads the same as "<owner>/<page>".
    const parts = rest.split("/").flatMap((p) => { try { return decodeURIComponent(p).split("/"); } catch { return [""]; } });
    if (parts[0] === "link" && parts.length > 1) {
      const [, token, page, ...more] = parts;
      const opened = permissions.openLink(token!);
      if (opened === "expired") throw new WriteError(410, "This link has expired");
      const at = opened && { owner: opened.owner, page: page ?? opened.page, link: token };
      if (!at || more.length || !permissions.info(at.owner, at.page)) throw new WriteError(404, "Page unavailable");
      return at;
    }
    if (me === undefined) throw new WriteError(401, "Sign in required");
    const [owner, page] = parts.length === 2 ? [parts[0] === "me" ? me : Number(parts[0]), parts[1]!] : [me, parts[0]!];
    if (parts.length > 2 || !Number.isSafeInteger(owner) || !page || page.length > 8192 || page.includes("\0"))
      throw new WriteError(400, "Invalid page address");
    return { owner, page };
  }
  function open(address: string, me?: number) {
    const at = pageAddress(address, me);
    const role = permissions.roleOf(me, at.owner, at.page, at.link);
    if (!role) throw new WriteError(404, "Page unavailable");
    return { ...at, role };
  }

  return async ({ req, path, owner: me, key, server }) => {
    const live = route(path, "collab/(.+)");
    if (live) {
      if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") throw new WriteError(426, "Connect with a WebSocket");
      const { owner, page, role, link } = open(live[1]!, me);
      const { id, name, color } = me === undefined ? guest() : users.profile(me);
      if (server.upgrade(req, { data: collab.socketData(owner, page, { user: me, session: key, link }, { id, name, color }, !canEdit(role)) })) return UPGRADED;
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
    const embedded = route(path, "links/(.+)/bookmarks/([^/]+)");
    if (embedded && req.method === "GET") {
      const { owner, page, link } = open("link/" + embedded[1]!, me);
      return json(deps.embedded(owner, page, link!, decodeSegment(embedded[2]!)));
    }
    const linked = route(path, "links/(.+)");
    if (linked && req.method === "GET") {
      const { owner, page: id, role, link } = open("link/" + linked[1]!, me);
      const { name, color } = users.profile(owner);
      const ref = ({ id, title, icon, kind }: PageInfo) => ({ id, title, icon, kind });
      return json({
        owner: { name, color }, page: ref(permissions.info(owner, id)!), role,
        children: permissions.children(owner, id, (child) => permissions.roleOf(me, owner, child, link)).map(ref),
        url: `${browserOrigin(req)}/p/${link}/${segment(id)}`,
      });
    }
  };
}
