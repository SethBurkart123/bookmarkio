import type { Bookmark, Item } from "../../src/contracts";

export function socialMediaUrl(url: URL) {
  if (/(^|\.)instagram\.com$/i.test(url.hostname)) return /^\/(?:p|reels?|tv)\/[\w-]+\/?$/.test(url.pathname);
  return /(^|\.)facebook\.com$/i.test(url.hostname) && (/^\/(?:reels?\/\d+|share\/[rv]\/[^/]+)\/?$/.test(url.pathname) ||
    /\/videos\/\d+\/?$/.test(url.pathname) || (url.pathname.startsWith("/watch") && !!url.searchParams.get("v")));
}

/** Public metadata only. Keep the permalink as the video reference because CDN links expire. */
export async function socialMediaDetails(b: Bookmark): Promise<Partial<Item> | undefined> {
  const url = URL.parse(b.url);
  if (!url || !socialMediaUrl(url) || b.meta.socialMediaRead || !Bun.which("yt-dlp")) return;
  const proc = Bun.spawn(["yt-dlp", "--ignore-config", "--no-playlist", "--skip-download", "--socket-timeout", "8", "--retries", "0", "-J", "--", url.href],
    { stdout: "pipe", stderr: "ignore" });
  const timeout = setTimeout(() => proc.kill(), 25_000);
  try {
    const data = await new Response(proc.stdout).text();
    if (await proc.exited !== 0) return;
    const info = JSON.parse(data);
    const attachments = [...b.attachments];
    if (info.thumbnail && !attachments.some(a => a.type === "image")) attachments.unshift({ type: "image", url: info.thumbnail });
    if (!attachments.some(a => a.type === "video") && (info.vcodec && info.vcodec !== "none" || info.formats?.some((f: { vcodec?: string }) => f.vcodec && f.vcodec !== "none")))
      attachments.push({ type: "video", url: b.url });
    return { title: info.title || b.title, text: info.description || b.text, author: info.uploader || b.author,
      attachments, meta: { socialMediaRead: true } };
  } finally { clearTimeout(timeout); }
}
