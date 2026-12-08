import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { connections } from "../src/connections";
import type { Grant } from "../src/contracts";

const all = { read: true, create: true, edit: true };
export const ADMIN: Grant = { bookmarks: all, notes: { ...all, delete: true }, admin: true };

/** A transport to the server's /mcp holding the key of a new connection with this grant. */
export const keyed = (url: string, grant = ADMIN, key = connections.create("test", grant).key) =>
  new StreamableHTTPClientTransport(new URL(url + "/mcp"), { requestInit: { headers: { Authorization: `Bearer ${key}` } } });
