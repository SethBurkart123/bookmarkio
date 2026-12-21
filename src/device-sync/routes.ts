import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { DeviceSync, probe, requestReset } from "./client";
import { createHosting } from "./hosting";
import { profile } from "../collab/desktop";
import { store } from "../store";
import type { SearchIndex } from "../contracts";

export function deviceSyncRoutes(app: Hono, index: SearchIndex) {
  const devices = new DeviceSync(index);
  const hosting = createHosting(() => {
    if (devices.state().remote === hosting.local()) void devices.sync().catch(() => {});
  });
  void hosting.resume();
  app.get("/api/me", c => c.json(profile()));
  app.patch("/api/me", async c => {
    const patch = z.object({ name: z.string().trim().min(1).max(60).optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() }).parse(await c.req.json());
    if (devices.state().server?.live) await devices.updateMe(patch);
    else store.setSetting("profile", { ...store.setting("profile", {}), ...patch });
    return c.json(profile());
  });
  app.get("/api/hosting", c => c.json(hosting.state()));
  app.put("/api/hosting", async c => {
    const input = z.discriminatedUnion("enabled", [
      z.object({ enabled: z.literal(true), name: z.string().min(1).max(60), email: z.email(), password: z.string().min(10).max(1024) }),
      z.object({ enabled: z.literal(false) }),
    ]).parse(await c.req.json());
    if (input.enabled) {
      const { remote } = await hosting.enable(input);
      const state = devices.state();
      if (state.remote && state.remote !== remote) await devices.disconnect();
      if (devices.state().remote !== remote) await devices.connect(remote, input.email, input.password, false);
    } else {
      if (devices.state().remote === hosting.local()) await devices.disconnect();
      await hosting.disable();
    }
    return c.json(hosting.state());
  });
  const api = new Hono();
  api.onError((error, c) => c.json({ error: error.message }, error instanceof HTTPException ? error.status : 400));
  api.get("/", c => c.json(devices.state()));
  api.post("/probe", async c => {
    const { remote } = z.object({ remote: z.string().min(1).max(2048) }).parse(await c.req.json());
    return c.json(await probe(remote));
  });
  api.post("/connect", async c => {
    const {remote, email, password, register, name, invite} = z.object({remote:z.string().min(1).max(2048), email:z.email(), password:z.string().min(1).max(1024), register:z.boolean(), name: z.string().max(60).optional(), invite: z.string().max(32).optional()}).parse(await c.req.json());
    return c.json(await devices.connect(remote,email,password,register,{ name: name || undefined, invite: invite || undefined }));
  });
  api.patch("/me", async c => c.json(await devices.updateMe(z.object({ name: z.string().min(1).max(60).optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() }).parse(await c.req.json()))));
  api.get("/devices", async c => c.json(await devices.devices()));
  api.get("/shared", async c => c.json(await devices.shared()));
  api.delete("/devices/:id", async c => { await devices.signOutDevice(c.req.param("id")); return c.json({}); });
  api.get("/people", async c => c.json(await devices.people()));
  api.patch("/people/:id", async c => { await devices.setRole(c.req.param("id"), z.object({ role: z.enum(["admin", "member"]) }).parse(await c.req.json()).role); return c.json({}); });
  api.delete("/people/:id", async c => { await devices.removePerson(c.req.param("id")); return c.json({}); });
  api.get("/invites", async c => c.json(await devices.invites()));
  api.post("/invites", async c => c.json(await devices.invite(z.object({ maxUses: z.number().int().min(1).max(100).optional(), days: z.number().int().min(1).max(90).optional() }).parse(await c.req.json()))));
  api.delete("/invites/:id", async c => { await devices.revokeInvite(c.req.param("id")); return c.json({}); });
  api.get("/server", async c => c.json(await devices.serverSettings()));
  api.patch("/server", async c => c.json(await devices.updateServer(z.object({ name: z.string().min(1).max(60).optional(), registration: z.enum(["open", "invite", "closed"]).optional() }).parse(await c.req.json()))));
  api.post("/disconnect", async c => { await devices.disconnect(); return c.json({}); });
  api.post("/sync", async c => { await devices.sync(); return c.json(devices.state()); });
  api.get("/account", async c => c.json(await devices.account()));
  api.post("/password", async c => {
    const {password, newPassword} = z.object({password:z.string().min(1).max(1024), newPassword:z.string().min(1).max(1024)}).parse(await c.req.json());
    await devices.changePassword(password, newPassword);
    return c.json({});
  });
  api.delete("/account", async c => {
    const {password} = z.object({password:z.string().min(1).max(1024)}).parse(await c.req.json());
    await devices.deleteAccount(password);
    return c.json({});
  });
  api.post("/password-reset", async c => {
    const {remote, email} = z.object({remote:z.url(), email:z.email()}).parse(await c.req.json());
    await requestReset(remote, email);
    return c.json({});
  });
  api.post("/billing/:kind", async c => c.json(await devices.billing(z.enum(["checkout","portal"]).parse(c.req.param("kind")))));
  api.get("/shares", async c => c.json(await devices.shares()));
  api.post("/shares", async c => c.json(await devices.share(await c.req.json())));
  api.patch("/shares/:id", async c => c.json(await devices.updateShare(c.req.param("id"), await c.req.json())));
  api.delete("/shares/:id", async c => { await devices.revoke(c.req.param("id")); return c.json({}); });
  // The Share panel's routes, passed to the server as they are; the server checks every one against the page's access.
  api.all("/page-access/*", async c => {
    const rest = c.req.path.slice(c.req.path.indexOf("/page-access/"));
    if (!/^\/page-access\/(me|\d+)\/[^/]+(\/[a-z-]+)?$/.test(rest)) throw new HTTPException(404, { message: "Route unavailable" });
    return c.json(await devices.sharing(c.req.method, "/v1" + rest, c.req.method === "GET" ? undefined : await c.req.json()));
  });
  api.get("/shared-pages", async c => c.json(await devices.sharing("GET", "/v1/shared-pages")));
  app.route("/api/device-sync", api);
  return () => {
    devices.stop();
    void hosting.stop();
  };
}
