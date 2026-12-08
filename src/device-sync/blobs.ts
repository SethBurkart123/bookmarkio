import { createHash } from "node:crypto";
import { lstat, mkdir, realpath, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Attachment, DeviceSyncProgress } from "../contracts";
import { paths } from "../paths";

export type BlobRequest = (path: string, init?: RequestInit) => Promise<Response>;
type SyncedAttachment = Attachment & { sha256?: string };

async function hash(file: Blob) {
  const digest = createHash("sha256");
  for await (const chunk of file.stream()) digest.update(chunk);
  return digest.digest("hex");
}

function metadata(a: Attachment, path?: string): Attachment {
  if (!["image", "video", "other"].includes(a.type)) throw new Error("Invalid attachment type");
  const local = a.path && a.url === "/media/" + a.path;
  if (!local) {
    const url = new URL(a.url);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid attachment URL");
  }
  return { type: a.type, url: local && path ? "/media/" + path : a.url };
}

async function localFile(path: string, createDirectory: boolean) {
  const parts = path.split("/");
  if (parts.length !== 2 || parts.some(p => !p || p === "." || p === ".." || /[\\\x00-\x1f]/.test(p))) throw new Error("Invalid media path");
  const directory = join(paths.media, parts[0]!);
  if (createDirectory) await mkdir(directory, { recursive: true });
  if (await realpath(directory) !== join(await realpath(paths.media), parts[0]!)) throw new Error("Invalid media directory");
  const name = join(directory, parts[1]!);
  const entry = await lstat(name).catch(error => { if (error.code !== "ENOENT") throw error; });
  if (entry && !entry.isFile()) throw new Error("Invalid media file");
  return Bun.file(name);
}

const transfer: RequestInit = { credentials: "omit", redirect: "error" };

function track(stream: ReadableStream<Uint8Array>, size: number, progress: DeviceSyncProgress) {
  progress.filesTotal++;
  progress.bytesTotal += size;
  let remaining = size;
  return stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      progress.bytesDone += chunk.byteLength;
      remaining -= chunk.byteLength;
      if (remaining < 0) { progress.bytesTotal -= remaining; remaining = 0; }
      controller.enqueue(chunk);
    },
    flush() { progress.bytesTotal -= remaining; },
  }));
}

const syncedPath = /^(?:files|sync)\/([a-f0-9]{64})\.[a-z0-9]{1,10}$/;

export async function uploadAttachments(attachments: SyncedAttachment[], request: BlobRequest, progress: DeviceSyncProgress): Promise<SyncedAttachment[]> {
  const result: SyncedAttachment[] = [];
  for (const a of attachments) {
    if (!a.path) { result.push(metadata(a)); continue; }
    let file: Bun.BunFile;
    let sha256: string;
    try {
      file = await localFile(a.path, false);
      sha256 = await hash(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const digest = a.path.match(syncedPath)?.[1];
      if (digest && (!a.sha256 || a.sha256 === digest)) {
        const remote = await request("/v1/blobs/" + digest, { ...transfer, method: "HEAD" });
        if (remote.ok) {
          result.push({ ...metadata(a, a.path), path: a.path, sha256: digest, bytes: a.bytes });
          continue;
        }
        if (remote.status !== 404) throw new Error("Media lookup HTTP " + remote.status);
      }
      if (a.url !== "/media/" + a.path) result.push(metadata(a));
      continue;
    }
    const ext = a.path.match(/\.([a-z0-9]{1,10})$/i)?.[1]?.toLowerCase() ?? "bin";
    const path = (a.path.startsWith("files/") ? "files/" : "sync/") + sha256 + "." + ext;
    const clean = metadata(a, path);
    const endpoint = "/v1/blobs/" + sha256;
    let response = await request(endpoint, { ...transfer, method: "HEAD" });
    if (response.status === 404) {
      response = await request(endpoint, { ...transfer, method: "PUT", headers: { "content-length": String(file.size) },
        body: track(file.stream(), file.size, progress) });
      if (response.ok) progress.filesDone++;
    }
    if (!response.ok) throw new Error("Media upload HTTP " + response.status);
    result.push({ ...clean, path, bytes: file.size, sha256 });
  }
  return result;
}

export async function downloadAttachments(attachments: SyncedAttachment[], request: BlobRequest, progress: DeviceSyncProgress): Promise<SyncedAttachment[]> {
  const result: SyncedAttachment[] = [];
  for (const a of attachments) {
    if (a.sha256 === undefined && a.path === undefined) { result.push(metadata(a)); continue; }
    const match = a.path?.match(syncedPath);
    if (!match || match[0] !== a.path || match[1] !== a.sha256) throw new Error("Invalid synced media reference");
    const path = match[0];
    const clean = metadata(a, path);
    const file = await localFile(path, true);
    if (!(await file.exists()) || await hash(file) !== a.sha256) {
      const response = await request("/v1/blobs/" + a.sha256, transfer);
      if (!response.ok) throw new Error("Media download HTTP " + response.status);
      const part = join(dirname(file.name!), crypto.randomUUID() + ".part");
      try {
        if (!response.body) throw new Error("Empty media response");
        const size = Number(response.headers.get("content-length") ?? a.bytes ?? 0);
        await Bun.write(part, new Response(track(response.body, Number.isSafeInteger(size) && size >= 0 ? size : 0, progress)));
        if (await hash(Bun.file(part)) !== a.sha256) throw new Error("Media download checksum mismatch");
        await rename(part, file.name!);
        progress.filesDone++;
      } finally { await rm(part, { force: true }); }
    }
    result.push({ ...clean, path, bytes: Bun.file(file.name!).size, sha256: a.sha256 });
  }
  return result;
}
