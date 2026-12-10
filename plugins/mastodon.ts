import {
  blocks,
  decodeHtml,
  definePlugin,
  formatFull,
  mediaSrc,
  type Attachment,
  type Author,
  type Block,
  type Bookmark,
  type MediaItem,
  type TextRun,
  type View,
} from "bookmarkio";

type Raw = Record<string, any>;
type Run = string | { text: string; href: string };
type PostAuthor = { name: string; user: string; instance: string; avatar?: string; url: string };
type Media = { attachment: number; type: "image" | "video" | "gifv"; poster?: string; alt?: string; width?: number; height?: number };
type Post = {
  id: string;
  url: string;
  createdAt: string;
  author: PostAuthor;
  runs: Run[]; // the content: text with its links, paragraphs as blank lines
  warning?: string;
  sensitive: boolean;
  language?: string;
  replyingTo?: string;
  media: Media[];
  counts: { replies: number; boosts: number; favourites: number };
  poll?: { options: { title: string; votes: number }[]; voters: number; closed: boolean };
  card?: { url: string; title: string; image?: string };
};
export type Meta = Omit<Post, "id" | "url" | "createdAt"> & { quoted?: Post };

// The status paths of Mastodon's web UI, for local and remote accounts, and its ActivityPub id.
const STATUS = /^\/(?:@[\w.-]+(?:@[\w.-]+)?|users\/[\w.-]+\/statuses)\/(\d+)\/?$/;
const BLOCK = /^(p|li|blockquote|pre|h[1-6])$/;

/** The status HTML as text and links. Mastodon hides "invisible" spans, ends "ellipsis" ones with …, and drops the RE: line of a quote. */
function parseRuns(content: string): Run[] {
  const out: Run[] = [];
  const open: string[] = []; // classes of the open spans and paragraphs
  let link: { text: string; href: string } | undefined;
  const add = (s: string) => {
    if (open.some((c) => /\b(invisible|quote-inline)\b/.test(c))) return;
    if (link) link.text += s;
    else if (typeof out.at(-1) === "string") out[out.length - 1] += s;
    else out.push(s);
  };
  for (const [, close, tag = "", attrs = "", text] of content.matchAll(/<(\/?)(\w+)([^>]*)>|<[^>]*>|([^<]+)/g)) {
    if (text) add(decodeHtml(text));
    const name = tag.toLowerCase();
    if (name === "br") add("\n");
    if (BLOCK.test(name)) add("\n\n");
    if (name === "span" || name === "p") {
      if (!close) open.push(attrs.match(/class="([^"]*)"/)?.[1] ?? "");
      else if (open.pop()?.includes("ellipsis")) add("…");
    }
    if (name === "a" && !close) {
      const href = decodeHtml(attrs.match(/href="([^"]*)"/)?.[1] ?? "");
      link = /^https?:\/\//i.test(href) ? { text: "", href } : undefined;
    } else if (name === "a" && link) {
      const done = link;
      link = undefined;
      if (done.text) out.push(done);
    }
  }
  if (typeof out[0] === "string") out[0] = out[0].trimStart();
  const end = out.length - 1;
  if (typeof out[end] === "string") out[end] = out[end].trimEnd();
  return out.map((r) => (typeof r === "string" ? r.replace(/\s*\n\s*\n\s*/g, "\n\n") : r)).filter((r) => r !== "");
}

const plain = (rs: Run[]) => rs.map((r) => (typeof r === "string" ? r : r.text)).join("");

const toAuthor = (a: PostAuthor): Author => ({
  name: a.name,
  handle: `${a.user}@${a.instance}`,
  url: a.url,
  avatar: a.avatar,
});

function parsePost(s: Raw, attachments: Attachment[]): Post {
  const a = s.account;
  const [user, instance = new URL(a.url).hostname] = String(a.acct).split("@");
  const media = (s.media_attachments ?? []).flatMap((m: Raw): Media[] => {
    const url = m.url || m.remote_url;
    if (!url || !/^https?:\/\//i.test(url) || !["image", "video", "gifv"].includes(m.type)) return [];
    const width: number | undefined = m.meta?.original?.width;
    const height: number | undefined = m.meta?.original?.height;
    const alt: string | undefined = m.description ?? undefined;
    const poster: string | undefined = m.type === "image" ? undefined : m.preview_url || undefined;
    const duration: number | undefined = typeof m.meta?.original?.duration === "number" ? m.meta.original.duration : undefined;
    const attachment = attachments.push({
      type: m.type === "image" ? "image" : "video",
      url,
      width,
      height,
      alt,
      poster,
      duration,
    }) - 1;
    return [{ attachment, type: m.type, poster, alt, width, height }];
  });
  const poll = s.poll && {
    options: s.poll.options.map((o: Raw) => ({ title: o.title, votes: o.votes_count ?? 0 })),
    voters: s.poll.voters_count ?? s.poll.votes_count ?? 0,
    closed: !!s.poll.expired,
  };
  return {
    id: s.uri,
    url: s.url ?? s.uri,
    createdAt: s.created_at,
    language: s.language ?? undefined,
    author: { name: a.display_name || a.username, user: user!, instance, avatar: a.avatar_static, url: a.url },
    runs: parseRuns(s.content),
    warning: s.spoiler_text || undefined,
    sensitive: !!s.sensitive,
    media,
    poll,
    replyingTo: s.mentions?.find((m: Raw) => m.id === s.in_reply_to_account_id && m.id !== a.id)?.acct,
    counts: { replies: s.replies_count ?? 0, boosts: s.reblogs_count ?? 0, favourites: s.favourites_count ?? 0 },
    card: s.card?.url && s.card.title ? { url: s.card.url, title: s.card.title, image: s.card.image ?? undefined } : undefined,
  };
}

const toTextRuns = (rs: Run[]): TextRun[] =>
  rs.map((r) => (typeof r === "string" ? r : { text: r.text, url: r.href }));

function mediaBlock(p: Post, b: Bookmark<Meta>, view: "card" | "detail"): Block | undefined {
  if (!p.media.length) return;
  const items: MediaItem[] = p.media.map((m) => {
    const a = b.attachments[m.attachment];
    const width = m.width ?? a?.width ?? 16;
    const height = m.height ?? a?.height ?? 9;
    const alt = m.alt ?? a?.alt;
    if (m.type === "image") {
      return { type: "image", src: a && mediaSrc(a), width, height, alt };
    }
    if (view === "detail" && a?.path) {
      return {
        type: "video",
        src: mediaSrc(a),
        poster: m.poster ?? a.poster,
        width,
        height,
        alt,
        loop: m.type === "gifv",
        muted: m.type === "gifv",
      };
    }
    return {
      type: "video",
      poster: m.poster ?? a?.poster,
      width,
      height,
      alt,
      playAttachment: view === "detail" && a ? m.attachment : "",
      url: p.url,
    };
  });
  return {
    kind: "media",
    items,
    spoiler: p.sensitive && !p.warning ? "Sensitive media" : undefined,
  };
}

function pollBlock(p: Post): Block | undefined {
  if (!p.poll) return;
  const { options, voters, closed } = p.poll;
  const top = Math.max(...options.map((o) => o.votes));
  return {
    kind: "poll",
    options: options.map((o) => ({
      label: o.title,
      votes: o.votes,
      percent: voters ? Math.round((o.votes / voters) * 100) : 0,
      winner: closed && o.votes === top && top > 0,
    })),
    footer: `${formatFull(voters)} ${voters === 1 ? "voter" : "voters"}${closed ? " · Closed" : ""}`,
  };
}

function linkCardBlock(p: Post): Block | undefined {
  if (p.media.length || p.poll || !p.card) return;
  const domain = URL.parse(p.card.url)?.hostname.replace(/^www\./, "");
  return {
    kind: "link-card",
    url: p.card.url,
    title: p.card.title,
    domain,
    image: p.card.image,
  };
}

function contentBlocks(p: Post, b: Bookmark<Meta>, view: "card" | "detail", clamp?: number): Block[] {
  const inner = blocks(
    p.runs.length > 0 && { kind: "text", content: toTextRuns(p.runs), lang: p.language, clamp },
    mediaBlock(p, b, view),
    pollBlock(p),
    linkCardBlock(p),
  );
  return p.warning ? [{ kind: "disclosure", summary: p.warning, blocks: inner }] : inner;
}

export default definePlugin<Meta>({
  id: "mastodon",
  name: "Mastodon",
  site: "https://joinmastodon.org",
  // Any host may run Mastodon: check path shape synchronously, then probe the instance's public API.
  async probe(url, ctx) {
    const id = url.pathname.match(STATUS)?.[1];
    if (!id) return;
    const res = await ctx.fetch(`${url.origin}/api/v1/statuses/${id}`, {
      headers: { Accept: "application/json" },
    }).catch(() => undefined);
    const raw: Raw | undefined = res?.ok ? await res.json().catch(() => undefined) : await res?.body?.cancel();
    const s = raw?.reblog ?? raw;
    if (typeof s?.uri !== "string" || typeof s.content !== "string" || typeof s.account?.acct !== "string") return;
    const attachments: Attachment[] = [];
    const { id: externalId, url: link, createdAt, ...body } = parsePost(s, attachments);
    const q = s.quote?.quoted_status;
    const meta: Meta = { ...body, quoted: q?.uri && q.account ? parsePost(q, attachments) : undefined };
    const quoted = meta.quoted && `\n\n${meta.quoted.author.name} (@${meta.quoted.author.user}@${meta.quoted.author.instance}): ${plain(meta.quoted.runs)}`;
    const text = [body.warning, plain(body.runs), ...(body.poll?.options.map((o) => o.title) ?? [])].filter(Boolean).join("\n\n") + (quoted || "");
    return {
      externalId,
      url: link,
      createdAt,
      author: `${body.author.name} (@${body.author.user}@${body.author.instance})`,
      creator: toAuthor(body.author),
      site: { name: body.author.instance },
      text,
      attachments,
      meta,
    };
  },
  render(b, view): View {
    const m = (b.meta ?? {}) as Partial<Meta>;
    const author: PostAuthor = m.author ?? {
      name: b.creator?.name ?? b.author ?? "Mastodon",
      user: b.creator?.handle?.split("@")[0] ?? "",
      instance: b.site?.name ?? URL.parse(b.url)?.hostname ?? "",
      avatar: b.creator?.avatar,
      url: b.creator?.url ?? b.url,
    };
    const counts = m.counts ?? { replies: 0, boosts: 0, favourites: 0 };
    const p: Post = {
      id: b.externalId,
      url: b.url,
      createdAt: b.createdAt ?? "",
      author,
      runs: m.runs ?? (b.text ? [b.text] : []),
      warning: m.warning,
      sensitive: !!m.sensitive,
      language: m.language,
      replyingTo: m.replyingTo,
      media: m.media ?? [],
      counts,
      poll: m.poll,
      card: m.card,
    };
    return {
      blocks: blocks(
        m.replyingTo && { kind: "context", icon: "reply-arrow", text: `@${m.replyingTo}` },
        { kind: "header", author: toAuthor(p.author), time: p.createdAt, timeUrl: p.url },
        ...contentBlocks(p, b, view, view === "card" ? 3 : undefined),
        m.quoted && {
          kind: "quote",
          view: {
            blocks: blocks(
              { kind: "header", author: toAuthor(m.quoted.author), time: m.quoted.createdAt, timeUrl: m.quoted.url },
              ...contentBlocks(m.quoted, b, view),
            ),
          },
        },
        m.counts && {
          kind: "metrics",
          items: [
            { icon: "reply", value: counts.replies, label: "Replies" },
            { icon: "repost", value: counts.boosts, label: "Boosts" },
            { icon: "star", value: counts.favourites, label: "Favourites" },
          ],
        },
      ),
    };
  },
});
