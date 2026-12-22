import type { Server } from "bun";
import type { CollabSocket } from "./collab";

/** A signed-in request, as each group of routes sees it. key is the digest of the sign-in's token. */
export type Signed = { req: Request; url: URL; path: string; owner: number; key: string; server: Server<CollabSocket["data"]> };
/** A request that may have no account behind it. */
export type Anyone = Omit<Signed, "owner" | "key"> & Partial<Pick<Signed, "owner" | "key">>;
/** A group of routes: a response when one of them matches, undefined to let the next group look. */
export type Routes<R = Signed> = (request: R) => Promise<Answer> | Answer;
type Answer = Response | typeof UPGRADED | undefined;
/** The request became a WebSocket: Bun answers it, and fetch returns nothing. */
export const UPGRADED = Symbol("upgraded");
/** Reads a request's JSON object (8 MiB at most), or answers 400. */
export type ReadBody = (req: Request) => Promise<Record<string, any>>;

export const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
export const done = () => new Response(null, { status: 204 });
/** "/v1/<rest>" and the web app's "/api/<rest>" are the same route. */
export const route = (path: string, pattern: string) => new RegExp(`^/(?:v1|api)/${pattern}$`).exec(path);
