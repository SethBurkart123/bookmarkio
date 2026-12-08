import { createHash } from "node:crypto";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";

export async function serveBlob(req: Request, userBlobDirectory: string, digest: string): Promise<Response> {
  if (digest.length !== 64 || !/^[0-9a-f]+$/.test(digest)) return new Response(null, { status: 400 });
  const path = join(userBlobDirectory, digest);
  const file = Bun.file(path);
  switch (req.method) {
    case "HEAD":
    case "GET":
      if (!(await file.exists())) return new Response(null, { status: 404 });
      return new Response(req.method === "HEAD" ? null : file, {
        headers: { "content-length": String(file.size), "content-type": "application/octet-stream", "cache-control": "private, no-store" },
      });
    case "PUT": {
      await mkdir(userBlobDirectory, { recursive: true });
      const part = join(userBlobDirectory, crypto.randomUUID() + ".part");
      try {
        const hash = createHash("sha256");
        const stream = req.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) { hash.update(chunk); controller.enqueue(chunk); },
        }));
        await Bun.write(part, new Response(stream));
        if (hash.digest("hex") !== digest) return new Response(null, { status: 422 });
        await rename(part, path);
        return new Response(null, { status: 204 });
      } finally { await rm(part, { force: true }); }
    }
    default: return new Response(null, { status: 405, headers: { Allow: "GET, HEAD, PUT" } });
  }
}
