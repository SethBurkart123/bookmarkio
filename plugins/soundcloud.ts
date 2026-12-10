import { parseHTML } from "linkedom";
import { blocks, decodeHtml, definePlugin, formatDuration, mediaSrc, type CommentNode, type MetricItem } from "bookmarkio";

type Comment = { author: string; text: string; date?: string };
export type Meta = {
  kind: "track" | "set";
  authorUrl?: string;
  duration?: number;
  plays?: number;
  likes?: number;
  comments?: number;
  thread?: Comment[];
};

type OEmbed = { title?: string; author_name?: string; author_url?: string; description?: string; thumbnail_url?: string; html?: string };

const PATH = /^\/([\w-]+)\/(?:(sets)\/)?([\w-]+)(?:\/(s-\w+))?\/?$/;
const SITE = new Set("discover upload you search charts stream settings messages notifications pages jobs mobile stations feed pro imprint popular tags people terms-of-use creators artists signin logout connect".split(" "));
const TABS = new Set("tracks albums sets reposts likes followers following popular-tracks comments spotlight".split(" "));

const plain = (s: string) => decodeHtml(s.replace(/<[^>]*>/g, "")).trim();

function parseUrl(url: URL) {
  const [, user, sets, slug, secret] = (url.hostname.replace(/^(www|m)\./, "") === "soundcloud.com" && url.pathname.match(PATH)) || [];
  if (!user || SITE.has(user) || (!sets && TABS.has(slug!))) return;
  const path = `${user}/${sets ? "sets/" : ""}${slug}`.toLowerCase();
  const href = `https://soundcloud.com/${path}${secret ? `/${secret}` : ""}`;
  return { path, href, kind: (sets ? "set" : "track") as Meta["kind"] };
}

/** What the track page states in its tags: counts, ISO duration and the first <time pubdate> (the track's; later ones are comments'). */
function facts(page = "") {
  const count = (name: string) => Number(page.match(new RegExp(`"soundcloud:${name}" content="(\\d+)"`))?.[1] ?? NaN) || undefined;
  const [, h, m, s] = page.match(/itemprop="duration" content="PT(\d+)H(\d+)M(\d+)S"/)?.map(Number) ?? [];
  const { document } = parseHTML(page);
  const thread: Comment[] = [];
  for (const heading of document.querySelectorAll("section.comments > h2")) {
    const author = heading.querySelector("a")?.textContent?.trim();
    const body = heading.nextElementSibling;
    const text = body?.localName === "p" ? body.textContent?.trim() : undefined;
    const date = body?.nextElementSibling;
    if (author && text) thread.push({ author, text, date: date?.localName === "time" ? date.textContent?.trim() : undefined });
  }
  return {
    meta: {
      thread: thread.length ? thread : undefined,
      duration: s != null ? h! * 3600 + m! * 60 + s : undefined,
      plays: count("play_count"),
      likes: count("like_count"),
      comments: count("comments_count"),
    },
    createdAt: page.match(/<time pubdate>([^<]+)<\/time>/)?.[1],
  };
}

/** A SoundCloud track or set from its public oEmbed and page tags: artwork, artist, duration, date and counts. Nothing to sign in to or sync. */
export default definePlugin<Meta>({
  id: "soundcloud",
  name: "SoundCloud",
  site: "https://soundcloud.com",
  match(url) {
    const p = parseUrl(url);
    return p ? { externalId: p.path, url: p.href } : undefined;
  },
  async read(url, ctx) {
    const p = parseUrl(url);
    if (!p) return;
    const [o, read] = await Promise.all([
      ctx.json<OEmbed>(`https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(p.href)}`).catch(() => ({}) as OEmbed),
      ctx.text(p.href).then(facts, () => facts()),
    ]);
    if (o.html?.includes("%2Fusers%2F")) return; // a profile page under a path this does not know
    const page = !o.title || !o.thumbnail_url ? await ctx.page().catch(() => undefined) : undefined;
    const by = o.author_name && ` by ${o.author_name}`;
    const title = by && o.title?.endsWith(by) ? o.title.slice(0, -by.length) : (o.title ?? page?.title);
    const artwork = o.thumbnail_url ?? page?.image;
    const author = o.author_name ?? page?.author;
    return {
      externalId: p.path,
      url: p.href,
      title,
      text: o.description ? plain(o.description) : (page?.description ?? ""),
      author,
      creator: author ? { name: author, url: o.author_url } : undefined,
      site: { name: "SoundCloud" },
      createdAt: read.createdAt ?? page?.publishedAt,
      attachments: artwork ? [{ type: "image", url: artwork, width: 500, height: 500, alt: title }] : [],
      meta: { kind: p.kind, authorUrl: o.author_url, ...read.meta },
    };
  },
  render(b, view) {
    const m = b.meta;
    const art = b.attachments.find((a) => a.type === "image");
    const detail = view === "detail";
    const authorUrl = b.creator?.url ?? m.authorUrl;
    const metrics: MetricItem[] = [
      ...(m.plays != null ? [{ icon: "play" as const, value: m.plays, label: "Plays" }] : []),
      ...(m.likes != null ? [{ icon: "heart" as const, value: m.likes, label: "Likes" }] : []),
      ...(m.comments != null ? [{ icon: "reply" as const, value: m.comments, label: "Comments" }] : []),
      ...(b.createdAt ? [{ time: b.createdAt }] : []),
    ];
    const commentItems: CommentNode[] = (m.thread ?? []).map((c) => ({
      author: c.author,
      text: c.text,
      time: c.date,
    }));
    return {
      layout: !detail && art ? "media-aside" : undefined,
      blocks: blocks(
        art && {
          kind: "media",
          items: [{
            type: "image",
            src: mediaSrc(art),
            width: art.width ?? 500,
            height: art.height ?? 500,
            aspect: 1,
            alt: art.alt ?? b.title ?? "",
            badge: m.duration != null ? formatDuration(m.duration) : undefined,
            playAttachment: "",
            url: b.url,
          }],
        },
        { kind: "title", text: b.title ?? b.externalId, chips: m.kind === "set" ? [{ label: "Set" }] : undefined },
        b.author && {
          kind: "text",
          content: detail && authorUrl ? [{ text: b.author, url: authorUrl }] : b.author,
          tone: "muted",
        },
        metrics.length > 0 && { kind: "metrics", items: metrics },
        detail && b.text && { kind: "text", content: b.text },
        detail && commentItems.length > 0 && { kind: "comments", title: "Comments", items: commentItems },
      ),
    };
  },
});
