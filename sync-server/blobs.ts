import { createHash } from "node:crypto";
import { mkdir, rm, utimes } from "node:fs/promises";
import { WriteError } from "./writes";
import { join } from "node:path";

export async function serveBlob(req: Request, userBlobDirectory: string, digest: string, publish: (part:string,path:string,bytes:number) => void, limit: number|null = null): Promise<Response> {
  if (digest.length !== 64 || !/^[0-9a-f]+$/.test(digest)) return new Response(null, { status: 400 });
  const path = join(userBlobDirectory, digest);
  const file = Bun.file(path);
  switch (req.method) {
    case "HEAD":
    case "GET":
      if (!(await file.exists())) return new Response(null, { status: 404 });
      if (req.method === "HEAD") await utimes(path,new Date(),new Date());
      return new Response(req.method === "HEAD" ? null : file, {
        headers: { "content-length": String(file.size), "content-type": "application/octet-stream", "cache-control": "private, no-store" },
      });
    case "PUT": {
      await mkdir(userBlobDirectory, { recursive: true });
      if (limit !== null && await file.exists()) limit = Math.max(limit,file.size);
      const part = join(userBlobDirectory, crypto.randomUUID() + ".part");
      try {
        let bytes = 0;
        const hash = createHash("sha256");
        const stream = req.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            bytes += chunk.byteLength;
            if (limit !== null && bytes > limit) throw new WriteError(413,"Storage limit reached");
            hash.update(chunk);
            controller.enqueue(chunk);
          },
        }));
        await Bun.write(part, new Response(stream));
        if (hash.digest("hex") !== digest) return new Response(null, { status: 422 });
        publish(part,path,bytes);
        return new Response(null, { status: 204 });
      } finally { await rm(part, { force: true }); }
    }
    default: return new Response(null, { status: 405, headers: { Allow: "GET, HEAD, PUT" } });
  }
}

/** Stores bytes already in hand under their digest; publish charges them to the account, as a PUT does. */
export async function saveBlob(userBlobDirectory: string, digest: string, data: Blob, publish: (part:string,path:string,bytes:number) => void) {
  await mkdir(userBlobDirectory, { recursive: true });
  const part = join(userBlobDirectory, crypto.randomUUID() + ".part");
  try {
    await Bun.write(part, data);
    publish(part, join(userBlobDirectory, digest), data.size);
  } finally { await rm(part, { force: true }); }
}

function mediaType(head: Buffer) {
  const ascii = head.toString("latin1");
  if (head.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "image/png";
  if (head[0] === 255 && head[1] === 216 && head[2] === 255) return "image/jpeg";
  if (/^GIF8[79]a/.test(ascii)) return "image/gif";
  if (ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WEBP") return "image/webp";
  if (ascii.startsWith("%PDF-")) return "application/pdf";
  if (ascii.slice(4, 8) === "ftyp") return /^avi[fs]$/.test(ascii.slice(8, 12)) ? "image/avif" : "video/mp4";
  if (head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3) return "video/webm";
  if (ascii.startsWith("OggS")) return "audio/ogg";
  return "application/octet-stream";
}

/** Serve untrusted uploads from a narrow inline type list. Unknown formats download as attachments. */
export async function browserBlob(req: Request, directory: string, digest: string, imageOnly = false) {
  const file = Bun.file(join(directory, digest));
  if (!await file.exists()) return new Response(null, { status: 404 });
  const mime = mediaType(Buffer.from(await file.slice(0, 32).arrayBuffer()));
  if (imageOnly && !mime.startsWith("image/")) return new Response(null, { status: 404 });
  const headers = new Headers({ "Content-Type": mime, "Accept-Ranges": "bytes", "X-Content-Type-Options": "nosniff",
    // Named by its SHA-256, so a signed-in device keeps what it fetched once; a share's image goes when the share does.
    "Cache-Control": imageOnly ? "no-store" : "private, max-age=31536000, immutable", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'self'",
    "Cross-Origin-Resource-Policy": "same-origin", "Content-Disposition": mime === "application/octet-stream" ? "attachment" : "inline" });
  const range = req.headers.get("Range");
  let start = 0, end = file.size - 1;
  if (range) {
    const match = range.match(/^bytes=(\d*)-(\d*)$/);
    if (match && (match[1] || match[2])) {
      start = match[1] ? Number(match[1]) : Math.max(0, file.size - Number(match[2]));
      end = match[1] && match[2] ? Math.min(end, Number(match[2])) : end;
    } else start = file.size;
    if (!Number.isSafeInteger(start) || start > end || start >= file.size) {
      headers.set("Content-Range", `bytes */${file.size}`);
      return new Response(null, { status: 416, headers });
    }
    headers.set("Content-Range", `bytes ${start}-${end}/${file.size}`);
  }
  headers.set("Content-Length", String(end - start + 1));
  return new Response(req.method === "HEAD" ? null : file.slice(start, end + 1), { headers, status: range ? 206 : 200 });
}
