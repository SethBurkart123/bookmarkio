import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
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

// Reddit stores one DASH rendition as the fallback URL. Its sibling manifest lists every height and the audio track.
function videoSource(url: string) {
  return url.replace(/^(https:\/\/v\.redd\.it\/[a-z0-9]+\/)DASH_.+$/i, "$1DASHPlaylist.mpd");
}

function stream(url: string, type: string) {
  return /^(text\/html|application\/(?:dash\+xml|(?:vnd\.apple\.|x-)?mpegurl))/i.test(type) || /\.(m3u8|mpd)$/i.test(new URL(url).pathname);
}

async function download(a: Attachment, owner: string, maxBytes: number, height?: number): Promise<Attachment> {
  const dir = accountDir(owner);
  const variant = height ? a.variants?.[height] : undefined;
  if (height && (a.type !== "video" || (a.variants && !variant))) throw new Error("Unavailable resolution");
  const url = variant ?? (a.type === "video" ? videoSource(a.url) : a.url);
  const res = await fetchPublic(url);
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    throw new Error(`HTTP ${res.status}`);
  }
  if (Number(res.headers.get("content-length")) > maxBytes) {
    await res.body.cancel();
    throw new Error("over the size limit");
  }
  const contentType = res.headers.get("content-type") ?? "";
  const name = createHash("sha1").update(height ? JSON.stringify([url, height]) : url).digest("hex");
  await mkdir(dir, { recursive: true });

  if (a.type === "video" && stream(url, contentType)) {
    await res.body.cancel();
    const { file, quality } = await ytdlp(url, dir, name, maxBytes, height);
    return { ...a, quality, path: `${owner}/${file}`, bytes: Bun.file(join(dir, file)).size };
  }
  if (height && !variant) {
    await res.body.cancel();
    throw new Error("This file has no alternate resolutions");
  }

  // A page or script under an image name stays out; /media/* serves only passive types inline anyway.
  if (/html|xml|script/i.test(contentType)) {
    await res.body.cancel();
    throw new Error(`refused ${contentType}`);
  }
  const file = `${name}.${extension(url, contentType)}`;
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
    const quality = height ?? Number(Object.entries(a.variants ?? {}).find(([, src]) => src === url)?.[0]);
    return { ...a, path: `${owner}/${file}`, bytes, quality: quality || undefined };
  } catch (err) {
    await writer.end();
    await rm(part, { force: true });
    throw err;
  }
}

async function runYtdlp(url: string, ...args: string[]) {
  const { path: bin } = resolveYtdlp();
  if (!bin) throw new Error("video download requires yt-dlp");
  const proc = Bun.spawn([bin, ...YTDLP_SAFE_FLAGS, "--no-playlist", ...args, "--", url], { stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  if (await proc.exited !== 0) throw new Error(err.match(/ERROR: (.*)/)?.[1] ?? "yt-dlp failed");
  return out.trim();
}

async function qualities(a: Attachment): Promise<number[]> {
  if (a.variants) return Object.keys(a.variants).map(Number).sort((a, b) => b - a);
  const url = videoSource(a.url);
  const res = await fetchPublic(url);
  await res.body?.cancel();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (!stream(url, res.headers.get("content-type") ?? "")) return [];
  const formats: { height?: number; vcodec?: string; acodec?: string; has_drm?: boolean }[] =
    JSON.parse(await runYtdlp(url, "--skip-download", "--print", "%(formats.:.{height,vcodec,acodec,has_drm})j"));
  const audio = formats.some(f => f.acodec && f.acodec !== "none" && !f.has_drm);
  const merge = Bun.which("ffmpeg") && formats.some(f => f.vcodec === "none" && !f.has_drm);
  const heights = new Set<number>();
  for (const f of formats)
    if (f.height && f.vcodec !== "none" && !f.has_drm && (!audio || merge || f.acodec !== "none")) heights.add(f.height);
  return [...heights].sort((a, b) => b - a);
}

async function ytdlp(url: string, dir: string, name: string, maxBytes: number, height?: number) {
  const exact = `[height=${height}]`;
  const format = height ? ["-f", Bun.which("ffmpeg") ? `bv${exact}+ba/b${exact}/bv${exact}` : `b${exact}/bv${exact}`] : [];
  const temp = await mkdtemp(join(dir, ".download-"));
  try {
    const out = await runYtdlp(url, ...format, "--max-filesize", String(maxBytes), "-S", "res:720,vcodec:h264,ext:mp4:m4a",
      "--print", "after_move:%(height)s %(filename)s", "-o", `${name}.%(ext)s`, "-P", temp);
    const printed = out.split(/[/\\]/).pop() ?? "";
    if (!/^[0-9a-f]{40}\.[a-z0-9]+$/.test(printed)) throw new Error("yt-dlp saved nothing (too big or unsupported)");
    if (Bun.file(join(temp, printed)).size > maxBytes) throw new Error("over the size limit");
    await rename(join(temp, printed), join(dir, printed));
    return { file: printed, quality: Number(out.split(" ")[0]) || height };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

/** Puts saved files on the stored bookmark. Re-reads it: sync may have updated it meanwhile, or its account may be gone. */
async function keep(id: string, saved: Map<string, Attachment>) {
  const current = store.bookmarks({ ids: [id] })[0];
  if (!current) {
    for (const a of saved.values()) await rm(join(paths.media, a.path!), { force: true });
    return;
  }
  current.attachments = current.attachments.map(a => {
    const next = saved.get(a.url);
    if (!next || a.path === next.path) return a;
    if (!a.path) return next;
    if (a.type !== "video") return a;
    next.copies = {
      ...a.copies,
      [a.quality ?? "auto"]: { path: a.path, bytes: a.bytes ?? 0 },
      [next.quality ?? "auto"]: { path: next.path!, bytes: next.bytes! },
    };
    return next;
  });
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

export function mediaPaths(b: Bookmark) {
  return b.attachments.flatMap(a => a.copies ? Object.values(a.copies).map(c => c.path) : a.path ? [a.path] : []);
}

/** A retained post may still use its original account directory, even after that account is removed. */
export async function removeOrphanMedia(account: string, removed: Bookmark[]) {
  const retained = new Set(store.bookmarks().flatMap(mediaPaths));
  for (const owner of new Set([account, ...removed.map(b => b.accountId)])) {
    if (owner === FILES) continue;
    const dir = accountDir(owner);
    if (![...retained].some(path => path?.startsWith(owner + "/")) && !store.account(owner)) {
      await rm(dir, { recursive: true, force: true });
    } else {
      for (const path of removed.flatMap(mediaPaths))
        if (path.startsWith(owner + "/") && !retained.has(path)) {
          const name = path.slice(owner.length + 1);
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
        const todo = bookmark.attachments.filter((a) => !a.path && policy[SWITCH[a.type]]);

        const saved = new Map<string, Attachment>();
        await Promise.all(
          todo.map((a) =>
            limited(async () => {
              try {
                saved.set(a.url, await download(a, bookmark.accountId, policy.maxMb * 1024 * 1024));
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

    async qualities(bookmark, index) {
      const a = bookmark.attachments[index];
      if (a?.type !== "video" || bookmark.accountId === FILES) return [];
      return limited(() => qualities(a));
    },

    async saveOne(bookmark, index, height) {
      const a = bookmark.attachments[index];
      if (!a) throw new Error("no such attachment");
      if (a.path && (height === undefined || (a.quality ?? 0) === height)) return a;
      const copy = a.copies?.[height || "auto"];
      if (height === 0 && !copy) throw new Error("No default copy saved");
      const saved = copy
        ? { ...a, ...copy, quality: height || undefined }
        : await limited(() => download(a, bookmark.accountId, policyOf(bookmark).maxMb * 1024 * 1024, height));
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
        b.attachments = b.attachments.filter(a => a.url !== `/media/${a.path}`).map(({ path, bytes, quality, copies, ...a }) => a);
        store.saveBookmark(b);
      }
    },
  };
}
