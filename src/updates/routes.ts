import type { Context, Hono } from "hono";
import { z } from "zod";
import { isValidChannelUrl, type Updater } from "./index";

const UpdateSettingsPatchSchema = z.object({
  autoUpdatePlugins: z.boolean().optional(),
  autoUpdateApp: z.boolean().optional(),
  channelUrl: z
    .string()
    .trim()
    .min(1)
    .refine(isValidChannelUrl, "channelUrl must use https:// or http://127.0.0.1 / http://localhost")
    .optional(),
});

async function parseJsonBody<T>(c: Context, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return { ok: false, error: "Invalid JSON body" };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: z.prettifyError(parsed.error) };
  }
  return { ok: true, data: parsed.data };
}

export function updateRoutes(app: Hono, updater: Updater) {
  app.get("/api/updates", async (c) => c.json(await updater.refreshStatus()));

  app.put("/api/updates", async (c) => {
    const parsed = await parseJsonBody(c, UpdateSettingsPatchSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      return c.json(updater.updateSettings(parsed.data));
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post("/api/updates/check", async (c) => {
    await updater.checkNow({ force: true });
    return c.json(updater.state());
  });

  app.post("/api/updates/app/install", async (c) => {
    const result = await updater.installAppUpdate();
    return c.json(result, result.ok ? 200 : 400);
  });
}
