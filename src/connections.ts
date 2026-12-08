import { createHash, randomBytes } from "node:crypto";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { Connection, Grant } from "./contracts";
import { body } from "./server/index";
import { db } from "./store";

// A key is 256 random bits, so a plain SHA-256 of it is as hard to reverse as the key is to guess; no slow hash needed.
db.run("CREATE TABLE IF NOT EXISTS connections (id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, doc TEXT NOT NULL)");

const hash = (key: string) => createHash("sha256").update(key).digest("hex");
const newKey = () => `bmk_${randomBytes(32).toString("base64url")}`;

const Can = z.boolean();
const Scope = z.union([Can, z.array(z.string().min(1)).max(500)]);
const GrantSchema: z.ZodType<Grant> = z.strictObject({
  bookmarks: z.strictObject({ read: Can, create: Can, edit: Can }),
  notes: z.strictObject({ read: Scope, create: Scope, edit: Scope, delete: Scope }),
  admin: Can,
});
const Name = z.string().trim().min(1).max(80);

/** A stored connection; one saved before each notes operation had its own scope held one page list for them all. */
function parse(doc: string): Connection {
  const c = JSON.parse(doc);
  const { pages, ...notes } = c.grant.notes;
  if (pages) c.grant.notes = Object.fromEntries(Object.entries(notes).map(([op, on]) => [op, on && pages]));
  return c;
}

function get(id: string): Connection {
  const row = db.query<{ doc: string }, [string]>("SELECT doc FROM connections WHERE id = ?").get(id);
  if (!row) throw new HTTPException(404, { message: `Unknown connection: ${id}` });
  return parse(row.doc);
}

const save = (c: Connection, key?: string) => {
  if (key) db.query("INSERT OR REPLACE INTO connections (id, hash, doc) VALUES (?, ?, ?)").run(c.id, hash(key), JSON.stringify(c));
  else db.query("UPDATE connections SET doc = ? WHERE id = ?").run(JSON.stringify(c), c.id);
  return c;
};

export const connections = {
  list: () => db.query<{ doc: string }, []>("SELECT doc FROM connections ORDER BY json_extract(doc, '$.createdAt')").all().map((r) => parse(r.doc)),

  create(name: string, grant: Grant) {
    const key = newKey();
    return { connection: save({ id: crypto.randomUUID(), name, grant, createdAt: new Date().toISOString() }, key), key };
  },

  update: (id: string, patch: { name?: string; grant?: Grant }) => save({ ...get(id), ...patch }),

  rotate(id: string) {
    const key = newKey();
    return { connection: save(get(id), key), key };
  },

  remove(id: string) {
    get(id);
    db.query("DELETE FROM connections WHERE id = ?").run(id);
  },

  /** The grant of the connection whose key an Authorization header carries, read on every request so a revoke or rotate takes effect at once. */
  authorize(header: string | null): Grant | undefined {
    const key = header?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!key) return;
    const row = db.query<{ doc: string }, [string]>("SELECT doc FROM connections WHERE hash = ?").get(hash(key));
    if (!row) return;
    const c = parse(row.doc);
    save({ ...c, lastUsedAt: new Date().toISOString() });
    return c.grant;
  },
};

// Only the app's own page reaches these: the server refuses other hosts and origins (any local process can still call them).
export function routes(app: Hono) {
  app.get("/api/connections", (c) => c.json(connections.list()));
  app.post("/api/connections", async (c) => {
    const { name, grant } = await body(c, z.object({ name: Name, grant: GrantSchema }));
    return c.json(connections.create(name, grant));
  });
  app.patch("/api/connections/:id", async (c) => c.json(connections.update(c.req.param("id"), await body(c, z.strictObject({ name: Name.optional(), grant: GrantSchema.optional() })))));
  app.post("/api/connections/:id/rotate", (c) => c.json(connections.rotate(c.req.param("id"))));
  app.delete("/api/connections/:id", (c) => {
    connections.remove(c.req.param("id"));
    return c.json({});
  });
}
