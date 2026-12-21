import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { DeviceSync, requestReset } from "./client";
import type { SearchIndex } from "../contracts";

export function deviceSyncRoutes(app: Hono, index: SearchIndex) {
  const devices = new DeviceSync(index);
  const api = new Hono();
  api.onError((error, c) => c.json({ error: error.message }, error instanceof HTTPException ? error.status : 400));
  api.get("/", c => c.json(devices.state()));
  api.post("/connect", async c => {
    const {remote, email, password, register} = z.object({remote:z.url(), email:z.email(), password:z.string().min(1).max(1024), register:z.boolean()}).parse(await c.req.json());
    return c.json(await devices.connect(remote,email,password,register));
  });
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
  return () => devices.stop();
}
