import { createHash } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_MEDIA_POLICY, type Attachment, type Bookmark, type Media } from "../contracts";
import { fetchPublic } from "../outbound";
import { paths } from "../paths";
import { store } from "../store";

const SWITCH = { image: "images", video: "videos", other: "other" } as const;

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

function accountDir(accountId: string): string {
  if (!accountId || accountId === "." || accountId === ".." || /[/\\]/.test(accountId)) throw new Error(`Bad account id: ${accountId}`);
  return join(paths.media, accountId);
}

/** Letters and digits only, from the URL path or else the content-type. */
function extension(url: string, contentType: string): string {
  const ext = new URL(url).pathname.match(/\.([a-z0-9]{1,5})$/i)?.[1] ?? contentType.match(/^[a-z]+\/([a-z0-9]+)/i)?.[1] ?? "bin";
  return ext.toLowerCase();
}

/** Downloads one attachment into dir and returns its file name. Throws when it fails or is too big. */
async function download(a: Attachment, dir: string, maxBytes: number): Promise<string> {
  const res = await fetchPublic(a.url);
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  if (Number(res.headers.get("content-length")) > maxBytes) throw new Error("over the size limit");
  const contentType = res.headers.get("content-type") ?? "";
  const name = createHash("sha1").update(a.url).digest("hex");
  await mkdir(dir, { recursive: true });

  if (a.type === "video" && contentType.startsWith("text/html")) {
    await res.body.cancel();
    return ytdlp(a.url, dir, name, maxBytes);
  }

  // A page or script under an image name stays out; /media/* serves only passive types inline anyway.
  if (/html|xml|script/i.test(contentType)) {
    await res.body.cancel();
    throw new Error(`refused ${contentType}`);
  }
  const file = `${name}.${extension(a.url, contentType)}`;
  const writer = Bun.file(join(dir, file)).writer();
  let bytes = 0;
  try {
    for await (const chunk of res.body) {
      bytes += chunk.length;
      if (bytes > maxBytes) throw new Error("over the size limit");
      writer.write(chunk);
    }
    await writer.end();
    return file;
  } catch (err) {
    await writer.end();
    await rm(join(dir, file), { force: true });
    throw err;
  }
}

/** A video URL that is a web page (YouTube etc.): let yt-dlp find the file, if it is installed. */
async function ytdlp(url: string, dir: string, name: string, maxBytes: number): Promise<string> {
  if (!Bun.which("yt-dlp")) throw new Error("video page and no yt-dlp");
  const proc = Bun.spawn(
    ["yt-dlp", "--no-playlist", "--max-filesize", String(maxBytes), "--print", "after_move:filename", "-o", `${name}.%(ext)s`, "-P", dir, "--", url],
    { stdout: "pipe", stderr: "ignore" },
  );
  const printed = (await new Response(proc.stdout).text()).trim().split(/[/\\]/).pop() ?? "";
  if ((await proc.exited) === 0 && /^[0-9a-f]{40}\.[a-z0-9]+$/.test(printed)) return printed;
  for (const leftover of new Bun.Glob(`${name}.*`).scanSync(dir)) await rm(join(dir, leftover), { force: true });
  throw new Error("yt-dlp saved nothing (too big or unsupported)");
}

export function createMedia(): Media {
  return {
    async save(bookmark: Bookmark) {
      try {
        const policy = store.account(bookmark.accountId)?.media ?? store.setting("media", DEFAULT_MEDIA_POLICY);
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
        if (!saved.size) return;

        // Re-read: sync may have updated the bookmark meanwhile, or its account may be gone.
        const current = store.bookmarks({ ids: [bookmark.id] })[0];
        if (!current) {
          for (const a of saved.values()) await rm(join(paths.media, a.path!), { force: true });
          return;
        }
        current.attachments = current.attachments.map((a) => (a.path ? a : (saved.get(a.url) ?? a)));
        store.saveBookmark(current);
      } catch (err) {
        console.warn(`media: save ${bookmark.id} failed: ${err instanceof Error ? err.message : err}`);
      }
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
      await rm(accountId === undefined ? paths.media : accountDir(accountId), { recursive: true, force: true });
      for (const b of store.bookmarks(accountId === undefined ? {} : { accountId })) {
        if (!b.attachments.some((a) => a.path)) continue;
        b.attachments = b.attachments.map(({ path, bytes, ...a }) => a);
        store.saveBookmark(b);
      }
    },
  };
}
