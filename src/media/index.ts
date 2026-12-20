import { createHash } from "node:crypto";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_MEDIA_POLICY, type Attachment, type Bookmark, type Media } from "../contracts";
import { fetchPublic } from "../outbound";
import { paths } from "../paths";
import { store } from "../store";
import { resolveYtdlp, YTDLP_SAFE_FLAGS } from "../updates/ytdlp";

const SWITCH = { image: "images", video: "videos", audio: "other", other: "other" } as const;

// A first sync can hand us thousands of bookmarks at once; never hit the network with more than 4.
let active = 0;
const waiting: (() => void)[] = [];
async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (active < 4) active++;
  else await new Promise<void>((resolve) => waiting.push(resolve)); // the finishing download hands us its slot
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

export function accountDir(accountId: string): string {
  if (!accountId || accountId === "." || accountId === ".." || /[/\\]/.test(accountId)) throw new Error(`Bad account id: ${accountId}`);
  return join(paths.media, accountId);
}

/** Letters and digits only, from the URL path or else the content-type. */
function extension(url: string, contentType: string): string {
  if (/^application\/pdf(?:;|$)/i.test(contentType)) return "pdf";
  const ext = new URL(url).pathname.match(/\.([a-z0-9]{1,5})$/i)?.[1] ?? contentType.match(/^[a-z]+\/([a-z0-9]+)/i)?.[1] ?? "bin";
  return ext.toLowerCase();
}

/** Downloads one attachment into dir and returns its file name. Throws when it fails or is too big. */
async function download(a: Attachment, dir: string, maxBytes: number): Promise<string> {
  const res = await fetchPublic(a.url);
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    throw new Error(`HTTP ${res.status}`);
  }
  if (Number(res.headers.get("content-length")) > maxBytes) {
    await res.body.cancel();
    throw new Error("over the size limit");
  }
  const contentType = res.headers.get("content-type") ?? "";
  const name = createHash("sha1").update(a.url).digest("hex");
  await mkdir(dir, { recursive: true });

  if (a.type === "video" && (contentType.startsWith("text/html") || /\.(m3u8|mpd)$/i.test(new URL(a.url).pathname))) {
    await res.body.cancel();
    return ytdlp(a.url, dir, name, maxBytes);
  }

  // A page or script under an image name stays out; /media/* serves only passive types inline anyway.
  if (/html|xml|script/i.test(contentType)) {
    await res.body.cancel();
    throw new Error(`refused ${contentType}`);
  }
  const file = `${name}.${extension(a.url, contentType)}`;
  // Another bookmark may already own this file, so a failed download must never touch it.
  const part = join(dir, `${file}.${crypto.randomUUID()}.part`);
  const writer = Bun.file(part).writer();
  let bytes = 0;
  try {
    for await (const chunk of res.body) {
      bytes += chunk.length;
      if (bytes > maxBytes) throw new Error("over the size limit");
      writer.write(chunk);
    }
    await writer.end();
    await rename(part, join(dir, file));
    return file;
  } catch (err) {
    await writer.end();
    await rm(part, { force: true });
    throw err;
  }
}

/** A watch page or streaming manifest: let bundled/OTA yt-dlp find the file. At most 720p, H.264 mp4 first, which every WebView plays. */
async function ytdlp(url: string, dir: string, name: string, maxBytes: number): Promise<string> {
  const { path: bin } = resolveYtdlp();
  if (!bin) throw new Error("video download requires yt-dlp");
  const proc = Bun.spawn(
    [bin, ...YTDLP_SAFE_FLAGS, "--no-playlist", "--max-filesize", String(maxBytes), "-S", "res:720,vcodec:h264,ext:mp4:m4a", "--print", "after_move:filename", "-o", `${name}.%(ext)s`, "-P", dir, "--", url],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const printed = out.trim().split(/[/\\]/).pop() ?? "";
  const downloaded = (await proc.exited) === 0 && /^[0-9a-f]{40}\.[a-z0-9]+$/.test(printed);
  const oversized = downloaded && Bun.file(join(dir, printed)).size > maxBytes;
  if (downloaded && !oversized) return printed;
  for (const leftover of new Bun.Glob(`${name}.*`).scanSync(dir)) await rm(join(dir, leftover), { force: true });
  throw new Error(oversized ? "over the size limit" : (err.match(/ERROR: (.*)/)?.[1] ?? "yt-dlp saved nothing (too big or unsupported)"));
}

/** Puts saved files on the stored bookmark. Re-reads it: sync may have updated it meanwhile, or its account may be gone. */
async function keep(id: string, saved: Map<string, Attachment>) {
  const current = store.bookmarks({ ids: [id] })[0];
  if (!current) {
    for (const a of saved.values()) await rm(join(paths.media, a.path!), { force: true });
    return;
  }
  current.attachments = current.attachments.map((a) => (a.path ? a : (saved.get(a.url) ?? a)));
  store.saveBookmark(current);
}

/** The files plugin's account id and media folder. Its files are the bookmarks themselves, so deleting saved media leaves them. */
export const FILES = "files";

/** Stores an upload under its SHA-256, so the same bytes land once and the client's name never reaches the path; the name gives only the extension. */
export async function keepUpload(file: Blob, name: string): Promise<{ sha: string; path: string }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha = createHash("sha256").update(bytes).digest("hex");
  const ext = file.type === "application/pdf" ? "pdf" : name.match(/\.([a-z0-9]{1,5})$/i)?.[1]?.toLowerCase() ?? "bin";
  const path = `${FILES}/${sha}.${ext}`;
  if (!(await Bun.file(join(paths.media, path)).exists())) await Bun.write(join(paths.media, path), bytes); // creates the folder
  return { sha, path };
}

/** A retained post may still use its original account directory, even after that account is removed. */
export async function removeOrphanMedia(account: string, removed: Bookmark[]) {
  const retained = new Set(store.bookmarks().flatMap(b => b.attachments.map(a => a.path)));
  for (const owner of new Set([account, ...removed.map(b => b.accountId)])) {
    if (owner === FILES) continue;
    const dir = accountDir(owner);
    if (![...retained].some(path => path?.startsWith(owner + "/")) && !store.account(owner)) {
      await rm(dir, { recursive: true, force: true });
    } else {
      for (const b of removed) for (const a of b.attachments)
        if (a.path?.startsWith(owner + "/") && !retained.has(a.path)) {
          const name = a.path.slice(owner.length + 1);
          if (name && name !== "." && name !== ".." && !/[/\\]/.test(name)) await rm(join(dir, name), { force: true });
        }
    }
  }
}

const policyOf = (b: Bookmark) => store.account(b.accountId)?.media ?? store.setting("media", DEFAULT_MEDIA_POLICY);

export function createMedia(): Media {
  return {
    async save(bookmark: Bookmark) {
      try {
        const policy = policyOf(bookmark);
        if (!policy.enabled) return;
        const dir = accountDir(bookmark.accountId);
        const todo = bookmark.attachments.filter((a) => !a.path && policy[SWITCH[a.type]]);

        const saved = new Map<string, Attachment>();
        await Promise.all(
          todo.map((a) =>
            limited(async () => {
              try {
                const file = await download(a, dir, policy.maxMb * 1024 * 1024);
                saved.set(a.url, { ...a, path: `${bookmark.accountId}/${file}`, bytes: Bun.file(join(dir, file)).size });
              } catch (err) {
                console.warn(`media: skipped ${a.url}: ${err instanceof Error ? err.message : err}`);
              }
            }),
          ),
        );
        if (saved.size) await keep(bookmark.id, saved);
      } catch (err) {
        console.warn(`media: save ${bookmark.id} failed: ${err instanceof Error ? err.message : err}`);
      }
    },

    async saveOne(bookmark: Bookmark, index: number) {
      const a = bookmark.attachments[index];
      if (!a) throw new Error("no such attachment");
      if (a.path) return a;
      const file = await limited(() => download(a, accountDir(bookmark.accountId), policyOf(bookmark).maxMb * 1024 * 1024));
      const saved = { ...a, path: `${bookmark.accountId}/${file}`, bytes: Bun.file(join(accountDir(bookmark.accountId), file)).size };
      await keep(bookmark.id, new Map([[a.url, saved]]));
      return saved;
    },

    async usage() {
      const usage: Record<string, number> = {};
      await mkdir(paths.media, { recursive: true });
      for await (const file of new Bun.Glob("*/*").scan(paths.media)) {
        const accountId = file.split(/[/\\]/)[0]!;
        usage[accountId] = (usage[accountId] ?? 0) + Bun.file(join(paths.media, file)).size;
      }
      return usage;
    },

    async delete(accountId?: string) {
      if (accountId === FILES) return;
      await mkdir(paths.media, { recursive: true });
      for (const dir of accountId === undefined ? await readdir(paths.media) : [accountId])
        if (dir !== FILES) await rm(accountDir(dir), { recursive: true, force: true });
      for (const b of store.bookmarks(accountId === undefined ? {} : { ownerId: accountId })) {
        if (b.accountId === FILES || !b.attachments.some((a) => a.path)) continue;
        b.attachments = b.attachments.filter(a => a.url !== `/media/${a.path}`).map(({ path, bytes, ...a }) => a);
        store.saveBookmark(b);
      }
    },
  };
}
