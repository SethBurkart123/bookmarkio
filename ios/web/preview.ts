// Serves the iOS web views in a desktop browser the way the app does: the built files at /, and /api, /media,
// /plugins.css and the live-editing sockets forwarded to a Bookmarkio server with a session token. For working on pages and posts without a phone.
//   BOOKMARKIO_SERVER=http://127.0.0.1:4786 BOOKMARKIO_TOKEN=... bun ios/web/preview.ts
// then open http://127.0.0.1:4790/#/page/<id> or /#/post/<id>.
import { resolve } from "node:path";

const server = process.env.BOOKMARKIO_SERVER ?? "http://127.0.0.1:4786";
const token = process.env.BOOKMARKIO_TOKEN;
if (!token) throw new Error("Set BOOKMARKIO_TOKEN to a session token from POST /v1/login");
const root = resolve(import.meta.dir, "../build/web");
const FORWARD = /^\/(api|media|v1)\/|^\/plugins\.css$/;

/** A page's live socket: the browser's, and the server's opened for it with the token. */
type Relay = { target: string; upstream?: WebSocket; queued: (string | Buffer<ArrayBuffer>)[] };

const preview = Bun.serve<Relay>({
  hostname: "127.0.0.1",
  port: Number(process.env.PORT ?? 4790),
  async fetch(req, self) {
    const url = new URL(req.url);
    const target = server.replace(/^http/, "ws") + url.pathname + url.search;
    if (/^\/(api|v1)\/collab\//.test(url.pathname) && self.upgrade(req, { data: { target, queued: [] } })) return;
    if (FORWARD.test(url.pathname)) {
      const headers = new Headers(req.headers);
      headers.set("authorization", `Bearer ${token}`);
      for (const name of ["host", "origin", "referer", "cookie"]) headers.delete(name);
      return fetch(server + url.pathname + url.search, { method: req.method, headers, body: req.body, redirect: "manual" });
    }
    const file = Bun.file(resolve(root, "." + (url.pathname === "/" ? "/index.html" : url.pathname)));
    return (await file.exists()) ? new Response(file) : new Response("Not found", { status: 404 });
  },
  websocket: {
    open(ws) {
      // Bun takes headers here; the DOM's type doesn't say so.
      const upstream = (ws.data.upstream = new WebSocket(ws.data.target, { headers: { authorization: `Bearer ${token}` } } as unknown as string[]));
      upstream.binaryType = "arraybuffer";
      upstream.onopen = () => ws.data.queued.splice(0).forEach((frame) => upstream.send(frame));
      upstream.onmessage = (e) => void ws.send(e.data);
      // 1005 and 1006 report a close without a code; they can't be sent as one.
      upstream.onclose = (e) => (e.code === 1006 ? ws.terminate() : e.code === 1005 ? ws.close() : ws.close(e.code, e.reason));
    },
    message(ws, frame) {
      if (ws.data.upstream?.readyState === WebSocket.OPEN) ws.data.upstream.send(frame);
      else ws.data.queued.push(frame);
    },
    close(ws, code, reason) {
      ws.data.upstream?.close(code === 1005 || code === 1006 ? 1000 : code, reason);
    },
  },
});
console.log(`iOS web views at ${preview.url}`);
