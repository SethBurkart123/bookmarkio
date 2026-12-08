import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { DeviceSync } from "./client";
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
  api.get("/shares", async c => c.json(await devices.shares()));
  api.post("/shares", async c => {
    const {plugin,collection} = z.object({plugin:z.string().min(1).max(256),collection:z.string().min(1).max(1024)}).parse(await c.req.json());
    return c.json(await devices.share(plugin,collection));
  });
  api.delete("/shares/:id", async c => { await devices.revoke(c.req.param("id")); return c.json({}); });
  app.route("/api/device-sync", api);
  return () => devices.stop();
}
