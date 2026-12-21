// Serves the iOS web views in a desktop browser the way the app does: the built files at /, and /api, /media and
// /plugins.css forwarded to a Bookmarkio server with a session token. For working on pages and posts without a phone.
//   BOOKMARKIO_SERVER=http://127.0.0.1:4786 BOOKMARKIO_TOKEN=... bun ios/web/preview.ts
// then open http://127.0.0.1:4790/#/page/<id> or /#/post/<id>.
import { resolve } from "node:path";

const server = process.env.BOOKMARKIO_SERVER ?? "http://127.0.0.1:4786";
const token = process.env.BOOKMARKIO_TOKEN;
if (!token) throw new Error("Set BOOKMARKIO_TOKEN to a session token from POST /v1/login");
const root = resolve(import.meta.dir, "../build/web");
const FORWARD = /^\/(api|media|v1)\/|^\/plugins\.css$/;

const preview = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.PORT ?? 4790),
  async fetch(req) {
    const url = new URL(req.url);
    if (FORWARD.test(url.pathname)) {
      const headers = new Headers(req.headers);
      headers.set("authorization", `Bearer ${token}`);
      for (const name of ["host", "origin", "referer", "cookie"]) headers.delete(name);
      return fetch(server + url.pathname + url.search, { method: req.method, headers, body: req.body, redirect: "manual" });
    }
    const file = Bun.file(resolve(root, "." + (url.pathname === "/" ? "/index.html" : url.pathname)));
    return (await file.exists()) ? new Response(file) : new Response("Not found", { status: 404 });
  },
});
console.log(`iOS web views at ${preview.url}`);
