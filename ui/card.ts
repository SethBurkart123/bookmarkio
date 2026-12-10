import { mediaSrc, type MediaItem, type MetricItem, type RenderedBookmark, type SerializedBlock, type SerializedView } from "../src/contracts.ts";

const DURATION = /^(\d+:)?\d+:\d\d$/;

/** What a compact view of a post (a grid tile, a table row, a reference) takes from it: a thumbnail, its length, a face, an icon and its counts. */
export type Card = {
  src?: string;
  /** Height over width, held between 2:1 and 3:4 so one tall picture cannot own a column. */
  ratio: number;
  duration?: string;
  metrics?: MetricItem[];
  /** Counts the post's HTML carries when it has no structured ones (a plugin that renders only custom markup). */
  metricsHtml?: string;
  avatar?: string;
  icon?: string;
};

const cards = new WeakMap<RenderedBookmark, Card>();
const clamp = (ratio: number) => Math.min(Math.max(ratio, 1 / 2), 4 / 3);
const clock = (seconds: number) => {
  const s = Math.round(seconds);
  const [h, m] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60)];
  return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(s % 60).padStart(2, "0")}`;
};

/** The blocks a card could take its media from: the top level, and inside disclosures (never inside a quote, which is someone else's picture). */
function* walk(blocks: SerializedBlock[]): Generator<SerializedBlock> {
  for (const block of blocks) {
    yield block;
    if (block.kind === "disclosure") yield* walk(block.blocks);
  }
}

function thumbnail(item: MediaItem, b: RenderedBookmark) {
  const src = item.type === "video" ? item.poster : item.type === "image" ? item.src : undefined;
  if (!src) return undefined;
  const attachment = typeof item.playAttachment === "number" ? b.attachments[item.playAttachment] : undefined;
  const ratio = item.width && item.height ? item.height / item.width : item.aspect ? 1 / item.aspect : undefined;
  const length = DURATION.test(item.badge ?? "") ? item.badge : attachment?.duration ? clock(attachment.duration) : undefined;
  return { src, ratio, duration: length };
}

function fromView(b: RenderedBookmark, view: SerializedView): Card {
  const blocks = [...walk(view.blocks)];
  let found: ReturnType<typeof thumbnail>;
  for (const block of blocks) {
    if (block.kind === "media") found ??= block.items.map((m) => thumbnail(m, b)).find(Boolean);
    else if (block.kind === "link-card" && block.image) found ??= { src: block.image, ratio: undefined, duration: undefined };
    else if (block.kind === "file") {
      const a = b.attachments[block.preview ?? block.attachment];
      if (a && (a.type === "image" || block.preview !== undefined)) found ??= { src: mediaSrc(a), ratio: block.previewSize ? block.previewSize[1] / block.previewSize[0] : a.width && a.height ? a.height / a.width : undefined, duration: undefined };
    }
  }
  const header = blocks.find((x) => x.kind === "header");
  return {
    src: found?.src,
    ratio: clamp(found?.ratio ?? 9 / 16),
    duration: found?.duration,
    metrics: blocks.find((x) => x.kind === "metrics")?.items,
    avatar: header?.author?.avatar,
    icon: header?.site?.icon,
  };
}

/** The structured fields, filled in from the attachments the post saved when its view shows no picture. */
function fromFields(b: RenderedBookmark, card: Card): Card {
  if (!card.src) {
    const a = b.attachments.find((x) => x.type === "image" || (x.type === "video" && x.poster));
    const src = a && (a.type === "image" ? mediaSrc(a) : a.poster);
    if (a && src) {
      card.src = src;
      card.ratio = clamp(a.width && a.height ? a.height / a.width : 9 / 16);
      if (a.type === "video" && a.duration) card.duration ??= clock(a.duration);
    }
  }
  card.avatar ??= b.creator?.avatar ?? (typeof b.meta.channelAvatar === "string" ? b.meta.channelAvatar : undefined);
  card.icon ??= b.site?.icon;
  return card;
}

/** The last resort, for a post that is only custom markup with nothing structured to read: its first plain picture and counts line. */
function fromHtml(markup: string, card: Card): Card {
  const doc = new DOMParser().parseFromString(markup, "text/html");
  const img = doc.querySelector("img:not([class])");
  card.src ??= img?.getAttribute("src") ?? doc.querySelector("video[poster]")?.getAttribute("poster") ?? undefined;
  if (img) card.ratio = clamp(Number(img.getAttribute("height")) / Number(img.getAttribute("width")) || 9 / 16);
  card.duration ??= [...(img?.parentElement?.children ?? [])].map((el) => el.textContent!.trim()).find((t) => DURATION.test(t));
  const depth = (el: Element | null): number => (el ? 1 + depth(el.parentElement) : 0);
  card.metricsHtml = [...doc.querySelectorAll(".metrics")].sort((x, y) => depth(x) - depth(y))[0]?.outerHTML;
  card.avatar ??= doc.querySelector("img.avatar")?.getAttribute("src") ?? undefined;
  card.icon ??= doc.querySelector("img.web-icon")?.getAttribute("src") ?? undefined;
  return card;
}

/** What a compact view takes from a post, read once per post: structured fields first, the view's blocks next, its HTML only when it is all custom. */
export function card(b: RenderedBookmark): Card {
  let c = cards.get(b);
  if (c) return c;
  const customOnly = b.view?.blocks.length === 1 && b.view.blocks[0]!.kind === "custom" ? b.view.blocks[0].html : undefined;
  c = b.view ? fromView(b, b.view) : { ratio: 9 / 16 };
  c = fromFields(b, c);
  if (customOnly && (!c.src || !c.metrics)) c = fromHtml(customOnly, c);
  cards.set(b, c);
  return c;
}
