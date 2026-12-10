import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseHTML } from "linkedom";
import type { Bookmark, Item } from "../../src/contracts";
import { fetchPublic } from "../../src/outbound";

type Identity = { authorAvatar?: string; authorHandle?: string; authorVerified?: boolean };
type VideoInfo = {
  title?: string; description?: string; uploader?: string; uploader_id?: string;
  thumbnail?: string; vcodec?: string; formats?: { vcodec?: string }[];
};

const hasVideo = (format: { vcodec?: string }) => !!format.vcodec && format.vcodec !== "none";
const avatarUrl = (value: unknown) => typeof value === "string" && /^https:\/\//i.test(value) ? value : undefined;

export function socialMediaUrl(url: URL) {
  if (/(^|\.)instagram\.com$/i.test(url.hostname)) return /^\/(?:p|reels?|tv)\/[\w-]+\/?$/.test(url.pathname);
  return /(^|\.)facebook\.com$/i.test(url.hostname) && (/^\/(?:reels?\/\d+|share\/[rv]\/[^/]+)\/?$/.test(url.pathname) ||
    /\/videos\/\d+\/?$/.test(url.pathname) || (url.pathname.startsWith("/watch") && !!url.searchParams.get("v")));
}

async function instagramIdentity(path: string): Promise<Identity | undefined> {
  const [, kind, shortcode] = path.split("/");
  const response = await fetchPublic(`https://www.instagram.com/${kind === "reels" ? "reel" : kind}/${shortcode}/embed/captioned/`,
    { signal: AbortSignal.timeout(8_000) });
  if (!response.ok) return;
  const source = await response.text();
  const embedded = /"contextJSON"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(source)?.[1];
  if (!embedded) return;
  const media = JSON.parse(JSON.parse(embedded)).gql_data?.shortcode_media;
  if (media?.shortcode !== shortcode || typeof media.owner?.username !== "string") return;
  const { username, profile_pic_url, is_verified } = media.owner;
  const avatar = avatarUrl(profile_pic_url);
  return { authorHandle: username, ...avatar && { authorAvatar: avatar },
    ...typeof is_verified === "boolean" && { authorVerified: is_verified } };
}

function facebookIdentity(source: string, ownerId: string, identity: Identity) {
  function read(value: unknown) {
    if (!value || typeof value !== "object") return;
    const profile = value as { id?: string; username?: string; profile_picture?: { uri?: string }; is_verified?: boolean };
    if (profile.id === ownerId) {
      const avatar = avatarUrl(profile.profile_picture?.uri);
      if (avatar) identity.authorAvatar ??= avatar;
      if (typeof profile.username === "string") identity.authorHandle ??= profile.username;
      if (typeof profile.is_verified === "boolean") identity.authorVerified ??= profile.is_verified;
    }
    for (const child of Object.values(value)) read(child);
  }
  const { document } = parseHTML(source);
  for (const script of document.querySelectorAll('script[type="application/json"]')) {
    try { read(JSON.parse(script.textContent ?? "")); } catch {}
  }
}

async function readVideo(command: string, url: URL, cwd?: string): Promise<VideoInfo | undefined> {
  const proc = Bun.spawn([command, "--ignore-config", "--no-playlist", "--skip-download", "--socket-timeout", "8", "--retries", "0",
    ...cwd ? ["--write-pages"] : [], "-J", "--", url.href], { cwd, stdout: "pipe", stderr: "ignore" });
  const timeout = setTimeout(() => proc.kill(), 25_000);
  try {
    const data = await new Response(proc.stdout).text();
    if (await proc.exited === 0) return JSON.parse(data);
  } finally { clearTimeout(timeout); }
}

/** Public metadata only. Keep the permalink as the video reference because CDN links expire. */
export async function socialMediaDetails(b: Bookmark): Promise<Partial<Item> | undefined> {
  const url = URL.parse(b.url);
  if (!url || !socialMediaUrl(url) || b.meta.socialMediaRead === 2) return;
  const instagram = /(^|\.)instagram\.com$/i.test(url.hostname);
  const command = Bun.which("yt-dlp");
  const pages = !instagram && command ? await mkdtemp(join(tmpdir(), "bookmark-facebook-")) : undefined;
  let identity: Identity | undefined;
  let info: VideoInfo | undefined;
  try {
    [info, identity] = await Promise.all([
      command ? readVideo(command, url, pages) : undefined,
      instagram ? instagramIdentity(url.pathname).catch(() => undefined) : undefined,
    ]);
    if (pages && info?.uploader_id) {
      identity = {};
      for (const file of new Bun.Glob("*.dump").scanSync(pages))
        facebookIdentity(await Bun.file(join(pages, file)).text(), info.uploader_id, identity);
    }
  } finally {
    if (pages) await rm(pages, { recursive: true, force: true });
  }
  if (!info && !identity) return;
  const attachments = [...b.attachments];
  if (info?.thumbnail && !attachments.some(a => a.type === "image")) attachments.unshift({ type: "image", url: info.thumbnail });
  if (info && !attachments.some(a => a.type === "video") && (hasVideo(info) || info.formats?.some(hasVideo)))
    attachments.push({ type: "video", url: b.url });
  const meta = { ...identity, socialMediaRead: 2 };
  return { title: info?.title || b.title, text: info?.description || b.text,
    author: info?.uploader || identity?.authorHandle || b.author, attachments, meta };
}
