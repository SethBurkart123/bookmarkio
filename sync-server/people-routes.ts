import type { collabService } from "./collab";
import { done, json, route, type ReadBody, type Routes } from "./routes";
import type { Users } from "./users";
import { WriteError } from "./writes";

/**
 * People on this server: your profile and signed-in devices, and for admins the server's settings, people and
 * invites. endSession and deleteAccount are the server's, so a sign-out or a deleted account cleans up the same way
 * wherever it starts.
 */
export function peopleRoutes(deps: {
  users: Users; collab: ReturnType<typeof collabService>; body: ReadBody;
  endSession(key: string): void;
  deleteAccount(target: number): Promise<void>;
  renamed(): void;
}): Routes {
  const { users, body } = deps;
  async function admin(rest: string, req: Request, me: number) {
    if (!users.isAdmin(me)) throw new WriteError(403, "Only an admin of this server can do that");
    if (rest === "settings" && req.method === "GET") return json(users.settings());
    if (rest === "settings" && req.method === "PATCH") {
      users.updateSettings(await body(req));
      deps.renamed();
      return json(users.settings());
    }
    if (rest === "users" && req.method === "GET") return json(users.users());
    const person = /^users\/(\d+)$/.exec(rest);
    if (person && req.method === "PATCH") {
      users.setRole(Number(person[1]), (await body(req)).role);
      return json(users.users());
    }
    if (person && req.method === "DELETE") {
      const target = Number(person[1]);
      if (target === me) throw new WriteError(400, "Delete your own account from your account settings");
      if (!users.exists(target)) throw new WriteError(404, "No such person");
      await deps.deleteAccount(target);
      return done();
    }
    if (rest === "invites" && req.method === "GET") return json(users.invites());
    if (rest === "invites" && req.method === "POST") return json(users.createInvite(me, await body(req)));
    const invite = /^invites\/([0-9a-f]{16})$/.exec(rest);
    if (invite && req.method === "DELETE") {
      users.revokeInvite(invite[1]!);
      return done();
    }
    throw new WriteError(404, "Route unavailable");
  }
  return async ({ req, path, owner: me, key }) => {
    if (route(path, "me")) {
      if (req.method === "GET") return json(users.profile(me));
      if (req.method === "PATCH") {
        const profile = users.updateProfile(me, await body(req));
        deps.collab.renamed(me, { id: profile.id, name: profile.name, color: profile.color });
        return json(profile);
      }
    }
    if (route(path, "devices") && req.method === "GET") return json(users.devices(me, key));
    const device = route(path, "devices/([0-9a-f]{16})");
    if (device && req.method === "DELETE") {
      deps.endSession(users.deviceSession(me, device[1]!));
      return done();
    }
    const adminRoute = route(path, "admin/(.*)");
    if (adminRoute) return admin(adminRoute[1]!, req, me);
  };
}
