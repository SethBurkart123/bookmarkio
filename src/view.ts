import { Html, html } from "./html";

/** Curated Lucide-style stroke icons (24x24 viewBox) shared across all plugins and host views. */
export const ICONS = {
  // Social & engagement
  reply: ["M7.9 20A9 9 0 1 0 4 16.1L2 22Z"],
  "reply-arrow": ["M20 18v-2a4 4 0 0 0-4-4H4", "m9 17-5-5 5-5"],
  repost: ["m2 9 3-3 3 3", "M13 18H7a2 2 0 0 1-2-2V6", "m22 15-3 3-3-3", "M11 6h6a2 2 0 0 1 2 2v10"],
  heart: ["M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"],
  bookmark: ["m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"],
  upvote: ["M9 18v-6H5l7-7 7 7h-4v6H9z"],
  "thumbs-up": ["M7 10v12", "M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"],
  star: ["M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"],
  eye: ["M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0", "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z"],
  "eye-off": ["M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49", "M14.084 14.158a3 3 0 0 1-4.242-4.242", "M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143", "m2 2 20 20"],
  users: ["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0", "M22 21v-2a4 4 0 0 0-3-3.87", "M16 3.13a4 4 0 0 1 0 7.75"],
  thread: ["M12 3v18", "M17 8l-5-5-5 5", "M17 16l-5 5-5-5"],

  // Code, packages & git
  download: ["M12 15V3", "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "m7 10 5 5 5-5"],
  fork: ["M12 18a3 3 0 1 0 0 0", "M6 6a3 3 0 1 0 0 0", "M18 6a3 3 0 1 0 0 0", "M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9", "M12 12v3"],
  "git-pull": ["M18 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z", "M6 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z", "M13 6h3a2 2 0 0 1 2 2v7", "M6 9v12"],
  "git-merge": ["M18 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z", "M6 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z", "M6 21V9a9 9 0 0 0 9 9"],
  "git-draft": ["M18 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z", "M6 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z", "M18 6V5", "M18 11v1", "M6 9v12"],
  "git-closed": ["M18 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z", "M6 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z", "M6 9v12", "m21 3-6 6", "m21 9-6-6", "M18 11.5V15"],
  "issue-open": ["M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z", "M12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z"],
  "issue-closed": ["M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z", "m9 12 2 2 4-4"],
  commit: ["M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z", "M3 12h6", "M15 12h6"],
  license: ["m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z", "m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z", "M7 21h10", "M12 3v18", "M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2"],
  tag: ["M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z", "M7.5 7a.5.5 0 1 0 0 1 .5.5 0 0 0 0-1Z"],
  package: ["M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z", "M12 22V12", "m3.3 7 7.703 4.734a2 2 0 0 0 1.994 0L20.7 7"],
  code: ["m18 16 4-4-4-4", "m6 8-4 4 4 4", "m14.5 4-5 16"],

  // Media, docs & links
  play: ["M6 3l14 9-14 9z"],
  music: ["M9 18V5l12-2v13", "M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z", "M18 13a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z"],
  list: ["M8 6h13", "M8 12h13", "M8 18h13", "M3 6h.01", "M3 12h.01", "M3 18h.01"],
  clock: ["M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z", "M12 6v6l4 2"],
  calendar: ["M8 2v4", "M16 2v4", "M3 10h18", "M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"],
  book: ["M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"],
  file: ["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z", "M14 2v4a2 2 0 0 0 2 2h4"],
  link: ["M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71", "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"],
  "external-link": ["M15 3h6v6", "M10 14 21 3", "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"],
  globe: ["M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z", "M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20", "M2 12h20"],
  check: ["M20 6 9 17l-5-5"],
  "check-circle": ["M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Z", "m9 12 2 2 4-4"],
  refresh: ["M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5", "M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16", "M16 16h5v5"],

  // Places & contact
  pin: ["M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0", "M12 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z"],
  phone: ["M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384"],
  navigate: ["M3 11 22 2 13 21 11 13 3 11z"],
  copy: ["M8 8h14v14H8z", "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"],
  camera: ["M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z", "M12 10a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z"],
  quote: ["M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z", "M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"],
  award: ["M12 2a6 6 0 1 0 0 12 6 6 0 0 0 0-12Z", "M15.477 12.89 17 22l-5-3-5 3 1.523-9.11"],
} as const;

export type IconName = keyof typeof ICONS;

export function iconSvg(name: IconName, label?: string): Html {
  return html`<svg class="icon" viewBox="0 0 24 24" ${label ? html`role="img" aria-label="${label}"` : html`aria-hidden="true"`}>${ICONS[name].map((d) => html`<path d="${d}" />`)}</svg>`;
}

export interface Author {
  name: string;
  handle?: string;
  url?: string;
  avatar?: string;
  verified?: boolean;
}

export type TextRun =
  | string
  | { text: string; url?: string; bold?: boolean; italic?: boolean; code?: boolean; tone?: "default" | "muted" | "accent" };

export interface MediaItem {
  type: "image" | "video" | "audio";
  src?: string;
  poster?: string;
  alt?: string;
  caption?: string;
  width?: number;
  height?: number;
  aspect?: number;
  fit?: "cover" | "contain";
  badge?: string;
  /** Index into bookmark.attachments for on-demand video download/play, or "" for a non-playable poster linking out. */
  playAttachment?: number | "";
  /** External link when clicking a non-playable poster/image. */
  url?: string;
  loop?: boolean;
  muted?: boolean;
  paper?: boolean;
  portrait?: boolean;
}

export interface MetricItem {
  icon?: IconName;
  label?: string;
  value?: number | string;
  /** Optional raw tooltip override. */
  title?: string;
  url?: string;
  /** Optional colored language/status dot (hex without #). */
  dot?: string;
  avatar?: string;
  time?: string;
  tone?: "default" | "muted" | "red" | "blue" | "green" | "orange" | "purple";
  active?: boolean;
}

export interface ChipItem {
  label: string;
  color?: string; // 6-char hex without #
  mono?: boolean;
  url?: string;
  tone?: "default" | "green" | "purple" | "red" | "orange" | "blue";
}

export interface FactItem {
  icon?: IconName;
  label: string;
  value?: string;
  url?: string;
  copy?: string;
  /** Render a 5-star rating bar (0..5) when set. */
  rating?: number;
}

export interface PollOption {
  label: string;
  votes?: number;
  percent?: number;
  winner?: boolean;
}

export interface ActionItem {
  action: "refresh" | "replies" | "link" | "copy";
  label: string;
  icon?: IconName;
  url?: string;
  value?: string;
  primary?: boolean;
}

export interface CommentNode {
  id?: string;
  author: string;
  authorUrl?: string;
  avatar?: string;
  time?: string;
  timeUrl?: string;
  badge?: string;
  score?: number | string;
  text?: string | TextRun[];
  html?: string;
  blocks?: Block[];
  replies?: CommentNode[];
}

export type Block =
  | { kind: "context"; icon?: IconName; text: string; url?: string }
  | { kind: "header"; author?: Author; site?: { name: string; icon?: string }; time?: string; timeUrl?: string; badge?: string; icon?: IconName; iconTone?: "default" | "muted" | "green" | "purple" | "red" | "orange" | "blue"; subtitle?: string }
  | { kind: "title"; text: string; url?: string; suffix?: string; suffixUrl?: string; chips?: ChipItem[]; tone?: "default" | "muted" }
  | { kind: "text"; content: string | TextRun[]; clamp?: number; tone?: "default" | "muted"; italic?: boolean; lang?: string }
  | { kind: "article"; html: string }
  | { kind: "code"; code: string; copyable?: boolean; maxLines?: number; compact?: boolean; wrap?: boolean }
  | { kind: "chips"; items: ChipItem[]; singleLine?: boolean }
  | { kind: "media"; items: MediaItem[]; layout?: "grid" | "gallery" | "hero"; spoiler?: string; heroTitle?: string }
  | { kind: "link-card"; url: string; title: string; domain?: string; description?: string; image?: string; compact?: boolean }
  | { kind: "quote"; view: View }
  | { kind: "poll"; options: PollOption[]; footer?: string }
  | { kind: "facts"; items: FactItem[] }
  | { kind: "metrics"; items: MetricItem[] }
  | { kind: "thread"; posts: View[]; activeIndex?: number }
  | { kind: "comments"; title?: string; items: CommentNode[] }
  | { kind: "file"; attachment: number; preview?: number; name: string; mime: string; bytes: number; excerpt?: string; previewSize?: [number, number] }
  | { kind: "actions"; items: ActionItem[] }
  | { kind: "disclosure"; summary: string; blocks: Block[]; open?: boolean }
  | { kind: "custom"; html: Html | string };

export interface View {
  /** Card layout hint: vertical stack (default) or thumbnail beside info (e.g. YouTube card). */
  layout?: "stack" | "media-aside";
  blocks: Block[];
}

/** JSON-safe View sent over HTTP to web/desktop clients (`Html` instances serialized to strings). */
export type SerializedBlock = Exclude<Block, { kind: "quote" } | { kind: "thread" } | { kind: "disclosure" } | { kind: "comments" } | { kind: "custom" }>
  | { kind: "quote"; view: SerializedView }
  | { kind: "thread"; posts: SerializedView[]; activeIndex?: number }
  | { kind: "disclosure"; summary: string; blocks: SerializedBlock[]; open?: boolean }
  | { kind: "comments"; title?: string; items: SerializedCommentNode[] }
  | { kind: "custom"; html: string };

export interface SerializedCommentNode extends Omit<CommentNode, "blocks" | "replies"> {
  blocks?: SerializedBlock[];
  replies?: SerializedCommentNode[];
}

export interface SerializedView {
  layout?: "stack" | "media-aside";
  blocks: SerializedBlock[];
}

function serializeComment(c: CommentNode): SerializedCommentNode {
  return {
    ...c,
    blocks: c.blocks?.map(serializeBlock),
    replies: c.replies?.map(serializeComment),
  };
}

function serializeBlock(block: Block): SerializedBlock {
  switch (block.kind) {
    case "custom":
      return { kind: "custom", html: String(block.html) };
    case "quote":
      return { kind: "quote", view: serializeView(block.view) };
    case "thread":
      return { kind: "thread", posts: block.posts.map(serializeView), activeIndex: block.activeIndex };
    case "disclosure":
      return { kind: "disclosure", summary: block.summary, blocks: block.blocks.map(serializeBlock), open: block.open };
    case "comments":
      return { kind: "comments", title: block.title, items: block.items.map(serializeComment) };
    default:
      return block;
  }
}

export function serializeView(view: View): SerializedView {
  return {
    ...(view.layout && { layout: view.layout }),
    blocks: view.blocks.map(serializeBlock),
  };
}

/** Normalize any render() return value (View, Html, or string) into a JSON-safe SerializedView. */
export function normalizeView(rendered: View | Html | string): SerializedView {
  if (rendered instanceof Html) return { blocks: [{ kind: "custom", html: rendered.value }] };
  if (typeof rendered === "string") return { blocks: [{ kind: "custom", html: rendered }] };
  return serializeView(rendered);
}

/** Compose an array of optional blocks, dropping falsy entries. */
export const blocks = (...items: (Block | false | "" | null | undefined)[]): Block[] =>
  items.filter((item): item is Block => !!item);

export function linksToImage(href: string) {
  return /\.(avif|gif|jpe?g|png|webp)$/i.test(URL.parse(href, "http://localhost")?.pathname ?? "");
}

const VALID_BLOCK_KINDS = new Set([
  "context", "header", "title", "text", "article", "code", "chips", "media",
  "link-card", "quote", "poll", "facts", "metrics", "thread", "comments", "file", "actions", "disclosure", "custom",
]);
const VALID_ATTACHMENT_TYPES = new Set(["image", "video", "audio", "other"]);

/** Runtime sanity checks for plugin-produced items; used by MCP test_plugin to catch mistakes early. */
export function validateItem(item: Record<string, unknown>, label = "item"): string[] {
  const warnings: string[] = [];
  if (typeof item.externalId !== "string" || !item.externalId.trim()) warnings.push(`${label}: missing non-empty externalId`);
  if (typeof item.url !== "string" || !URL.parse(item.url)) warnings.push(`${label}: invalid url (${String(item.url)})`);
  if (item.createdAt !== undefined && (typeof item.createdAt !== "string" || Number.isNaN(Date.parse(item.createdAt)))) {
    warnings.push(`${label}: invalid createdAt (${String(item.createdAt)})`);
  }
  if (item.attachments !== undefined) {
    if (!Array.isArray(item.attachments)) {
      warnings.push(`${label}: attachments must be an array`);
    } else {
      item.attachments.forEach((a: any, i: number) => {
        if (!a || !VALID_ATTACHMENT_TYPES.has(a.type)) warnings.push(`${label}.attachments[${i}]: invalid type (${String(a?.type)})`);
        if (typeof a?.url !== "string" || !URL.parse(a.url)) warnings.push(`${label}.attachments[${i}]: invalid url (${String(a?.url)})`);
      });
    }
  }
  return warnings;
}

/** Runtime sanity checks for a normalized SerializedView; catches unknown block kinds or missing required fields. */
export function validateView(view: SerializedView | undefined, label = "view"): string[] {
  const warnings: string[] = [];
  if (!view || !Array.isArray(view.blocks)) {
    warnings.push(`${label}: expected { blocks: [...] }`);
    return warnings;
  }
  if (!view.blocks.length) warnings.push(`${label}: blocks array is empty`);
  const checkBlocks = (list: SerializedBlock[], path: string) => {
    list.forEach((blk: any, i: number) => {
      const at = `${path}[${i}]`;
      if (!blk || typeof blk.kind !== "string" || !VALID_BLOCK_KINDS.has(blk.kind)) {
        warnings.push(`${at}: unknown block kind (${String(blk?.kind)})`);
        return;
      }
      if (blk.kind === "title" && typeof blk.text !== "string") warnings.push(`${at}: title block missing text`);
      if (blk.kind === "media" && !Array.isArray(blk.items)) warnings.push(`${at}: media block missing items array`);
      if (blk.kind === "quote") warnings.push(...validateView(blk.view, `${at}.view`));
      if (blk.kind === "thread") {
        if (!Array.isArray(blk.posts) || !blk.posts.length) warnings.push(`${at}: thread block missing posts`);
        else blk.posts.forEach((p: SerializedView, j: number) => warnings.push(...validateView(p, `${at}.posts[${j}]`)));
      }
      if (blk.kind === "disclosure" && Array.isArray(blk.blocks)) checkBlocks(blk.blocks, `${at}.blocks`);
    });
  };
  checkBlocks(view.blocks, `${label}.blocks`);
  return warnings;
}
