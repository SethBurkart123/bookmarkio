import { PluginMarkup } from "./plugin-markup";
import { useVirtualizer } from "@tanstack/react-virtual";
import { PlayIcon } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { RenderedBookmark } from "../src/contracts.ts";
import type { Plugin, TimelineProps } from "./feed.tsx";
import { PlatformIcon } from "./filters.tsx";
import { typing } from "./keys.ts";
import { TagPill, type Tag } from "./tags.tsx";
import { Slider } from "@/components/fluid/slider";
import { Tooltip } from "@/components/fluid/tooltip";
import { cn } from "@/lib/utils";

const SIZES = [180, 240, 320, 420]; // px, a tile's narrowest width at each step of TileSize
const GAP = 8; // px between tiles and around them
const NEAR_END = 1200; // px from the bottom at which the next page loads
const ARROWS: Record<string, [dx: number, dy: number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const DURATION = /^(\d+:)?\d+:\d\d$/;
const thisYear = new Date().getFullYear();
const short = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const long = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
/** A day, with its year when that is not this one. */
export const date = (iso: string) => (new Date(iso).getFullYear() === thisYear ? short : long).format(new Date(iso));
const tile = (id: string) => document.querySelector<HTMLElement>(`article[data-id="${CSS.escape(id)}"]`);

const depth = (el: Element | null): number => (el ? 1 + depth(el.parentElement) : 0);

type Card = { src?: string; ratio: number; duration?: string; metrics?: string; avatar?: string; icon?: string };
const cards = new WeakMap<RenderedBookmark, Card>();
/** What a tile takes from the plugin's own card, read once per post: plugins class their avatars and icons, so the first
 *  unclassed picture is the media (a video's poster too), a duration sits beside it, and `.metrics` is the counts line. */
export function card(b: RenderedBookmark) {
  let c = cards.get(b);
  if (c) return c;
  const doc = new DOMParser().parseFromString(b.html, "text/html");
  const img = doc.querySelector("img:not([class])");
  const ratio = Number(img?.getAttribute("height")) / Number(img?.getAttribute("width")) || 9 / 16;
  c = {
    src: img?.getAttribute("src") ?? undefined,
    ratio: Math.min(Math.max(ratio, 1 / 2), 4 / 3), // 2:1 to 3:4, so one tall picture cannot own a column
    duration: [...(img?.parentElement?.children ?? [])].map((el) => el.textContent!.trim()).find((t) => DURATION.test(t)),
    // The shallowest one is the post's own; replies and quotes inside the card can carry theirs.
    metrics: [...doc.querySelectorAll(".metrics")].sort((a, b) => depth(a) - depth(b))[0]?.outerHTML,
    // YouTube's card has no avatar of its own; its channel's is in the meta.
    avatar: doc.querySelector("img.avatar")?.getAttribute("src") ?? (b.meta.channelAvatar as string | undefined),
    icon: doc.querySelector("img.web-icon")?.getAttribute("src") ?? undefined, // a page's site icon, for pages without an author's face
  };
  cards.set(b, c);
  return c;
}

// The tile size step, shared by the top bar's control and the grid, and remembered like the view.
const SIZE = "bookmarkest.tile";
let size = 1;
try {
  const saved = Number(localStorage.getItem(SIZE) ?? size);
  if (saved in SIZES) size = saved;
} catch {}
const onSize = (changed: () => void) => {
  addEventListener("bookmarkest:tile", changed);
  return () => removeEventListener("bookmarkest:tile", changed);
};
const useSize = () => useSyncExternalStore(onSize, () => size);

/** Smaller or larger tiles; the panel's width still sets how many fit in a row. */
export function TileSize() {
  return (
    <Tooltip content="Tile size" side="left">
      <Slider
        size="compact"
        label="Tile size"
        min={0}
        max={SIZES.length - 1}
        step={1}
        showValue={false}
        className="mb-0 h-8 w-20"
        value={useSize()}
        onChange={(v) => {
          size = v as number;
          try {
            localStorage.setItem(SIZE, String(size));
          } catch {}
          dispatchEvent(new Event("bookmarkest:tile"));
        }}
      />
    </Tooltip>
  );
}

/** The library as a masonry of tiles, a sibling of the feed's Timeline: the same loaded items, selection and paging. */
export function BookmarkGrid({ t, edits, selected, picked, marks, platform, onSelect, onClick, onTag, children }: TimelineProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const data = useMemo(() => t.items.map((b) => (edits[b.id] ? { ...b, ...edits[b.id] } : b)), [t.items, edits]);

  const cols = Math.max(1, Math.floor((width - GAP) / (SIZES[useSize()]! + GAP)));
  const w = (width - GAP) / cols - GAP; // a tile's width
  // A first guess from the picture's shape and the text's length; each tile is measured once drawn.
  const estimate = (b: RenderedBookmark) => {
    const c = card(b);
    const text = c.src ? 40 : Math.min(8, Math.ceil(((b.title ?? b.text).length * 8) / w)) * 24;
    return (c.src ? (w - 16) * c.ratio + 8 : 0) + 40 + text + (c.metrics ? 24 : 0) + (b.tags.length ? 36 : 0);
  };
  const virtual = useVirtualizer({
    count: data.length,
    lanes: cols, // each tile goes to the shortest column
    gap: GAP,
    paddingStart: GAP,
    paddingEnd: GAP,
    getScrollElement: () => scroller.current,
    estimateSize: (i) => estimate(data[i]!),
    getItemKey: (i) => data[i]!.id,
    overscan: 3 * cols,
  });

  useLayoutEffect(() => {
    const s = scroller.current!;
    setWidth(s.clientWidth);
    const observer = new ResizeObserver(() => setWidth(s.clientWidth));
    observer.observe(s);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => void (scroller.current!.scrollTop = 0), [t.key]);
  // When the columns change (the reading pane or the tile size), the open or focused tile, else the top one, stays in view.
  const layout = useRef(cols);
  const focused = useRef<string>(undefined);
  const top = useRef(0); // the top-most visible tile, as of the last render
  useLayoutEffect(() => {
    if (layout.current === cols) return;
    layout.current = cols;
    const keep = data.findIndex((b) => b.id === (selected ?? focused.current));
    virtual.scrollToIndex(keep >= 0 ? keep : top.current, { align: keep >= 0 ? "auto" : "start" });
    // The tiles drawn before this scroll may have left the focused one out; it gets focus back once it is drawn again.
    if (document.activeElement === document.body && focused.current) requestAnimationFrame(() => tile(focused.current!)?.focus({ preventScroll: true }));
  }, [cols]);
  useLayoutEffect(() => {
    const y = virtual.scrollOffset ?? 0;
    top.current = virtual.getVirtualItems().reduce<{ index: number; start: number } | undefined>((a, v) => (v.end > y && (!a || v.start < a.start) ? v : a), undefined)?.index ?? 0;
  });
  useEffect(() => {
    if (virtual.getTotalSize() - (virtual.scrollOffset ?? 0) - scroller.current!.clientHeight < NEAR_END) t.more();
  });

  // The tile whose middle is nearest in that direction: the next one down the same column, or the beside one level with it.
  const near = (i: number, [dx, dy]: [number, number]) => {
    const all = virtual.measurementsCache;
    const at = all[i]!;
    const mid = (v: typeof at) => (v.start + v.end) / 2;
    let best = -1;
    for (const v of all)
      if (dx ? v.lane === at.lane + dx : v.lane === at.lane && (v.start - at.start) * dy > 0)
        if (best < 0 || Math.abs(mid(v) - mid(at)) < Math.abs(mid(all[best]!) - mid(at))) best = v.index;
    return best;
  };
  const keys = useRef<(e: KeyboardEvent) => void>(null);
  keys.current = (e) => {
    const el = e.target as HTMLElement;
    const arrow = ARROWS[e.key];
    if (!(arrow || e.key === "j" || e.key === "k" || e.key === "o") || e.metaKey || e.ctrlKey || e.altKey || typing(e)) return;
    const inGrid = el === document.body || scroller.current!.contains(el);
    if (arrow && !inGrid) return; // arrows scroll the reading pane when focus is there
    e.preventDefault();
    const i = data.findIndex((b) => b.id === selected);
    if (e.key === "o") return void (i >= 0 && Object.assign(document.createElement("a"), { href: data[i]!.url, target: "_blank", rel: "noreferrer" }).click());
    const j = i < 0 ? 0 : arrow ? near(i, arrow) : Math.min(Math.max(i + (e.key === "j" ? 1 : -1), 0), data.length - 1);
    if (!data[j]) return;
    virtual.scrollToIndex(j);
    onSelect(data[j].id);
    if (el !== document.body) requestAnimationFrame(() => tile(data[j]!.id)?.focus({ preventScroll: true }));
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current!(e);
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  return (
    <div
      ref={scroller}
      className={cn(
        "h-full overflow-y-auto overscroll-contain [overflow-anchor:none]",
        // Narrows to the feed's column when the reading pane opens beside it (the pane only opens at this width).
        selected && "min-[1100px]:w-(--col) min-[1100px]:border-e",
      )}
    >
      <div
        role="feed"
        aria-busy={t.loading}
        onFocus={(e) => (focused.current = (e.target as HTMLElement).closest("article")?.dataset.id)}
        className="relative"
        style={{ height: virtual.getTotalSize() }}
      >
        {virtual.getVirtualItems().map((v) => (
          <div
            key={v.key}
            ref={virtual.measureElement}
            data-index={v.index}
            className="absolute top-0"
            style={{ left: GAP + v.lane * (w + GAP), width: w, transform: `translateY(${v.start}px)` }}
          >
            <Tile
              b={data[v.index]!}
              position={v.index + 1}
              selected={data[v.index]!.id === selected}
              picked={picked.has(data[v.index]!.id)}
              marks={marks}
              platform={platform?.(data[v.index]!.plugin)}
              onClick={onClick}
              onTag={onTag}
            />
          </div>
        ))}
      </div>
      {/* Only the empty states: a skeleton below the tiles grows the scroll and then drops it when the page lands. */}
      {data.length === 0 && children}
    </div>
  );
}

type TileProps = {
  b: RenderedBookmark;
  position: number;
  selected: boolean;
  picked: boolean;
  marks: Record<string, Tag>;
  platform?: Plugin;
  onClick(id: string): void;
  onTag(tag: string): void;
};

const Tile = memo(function Tile({ b, position, selected, picked, marks, platform, onClick, onTag }: TileProps) {
  const c = card(b);
  const text = b.title ?? b.text.trim();
  return (
    <article
      data-id={b.id}
      tabIndex={0}
      aria-posinset={position}
      aria-setsize={-1}
      aria-current={selected || undefined}
      data-picked={picked || undefined}
      // A closed box, as tall as what it holds. The feed's row marks: the sidebar's selected surface, and half of it on hover.
      className="flex cursor-pointer flex-col gap-2 overflow-hidden rounded-xl p-2 outline-none hover:bg-sidebar-accent/50 aria-current:bg-sidebar-accent data-picked:bg-brand/10 focus-visible:not-aria-current:ring-2 focus-visible:not-aria-current:ring-ring"
      onClick={(e) => (e.target as Element).closest("button") || onClick(b.id)}
    >
      {c.src && (
        <div className="relative overflow-hidden rounded-lg bg-muted outline outline-border -outline-offset-1" style={{ aspectRatio: 1 / c.ratio }}>
          <img src={c.src} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
          {c.duration && (
            <span className="absolute end-1.5 bottom-1.5 flex items-center gap-1 rounded-md bg-black/70 px-1.5 text-white text-xs tabular-nums leading-5">
              <PlayIcon className="size-3 fill-current" />
              {c.duration}
            </span>
          )}
        </div>
      )}
      <div className="flex flex-col gap-1">
        <div className="flex h-5 items-center gap-1.5 text-muted-foreground text-xs">
          {platform && <PlatformIcon plugin={platform} className="size-3.5" />}
          <span className="truncate">{b.author}</span>
          <time className="ms-auto shrink-0 tabular-nums">{date(b.createdAt ?? b.savedAt)}</time>
        </div>
        {/* Without a picture the text takes its place, at a reading size and a longer clamp. */}
        <p className={c.src ? "line-clamp-2 font-medium text-sm leading-5" : "line-clamp-8 whitespace-pre-line text-[15px] leading-6"}>{text}</p>
        {/* The plugin's own counts line, held to one line: counts that don't fit wrap out of sight; the date is already above. */}
        {c.metrics && (
          <PluginMarkup data-plugin={b.plugin}
            className="plugin-body h-5 overflow-hidden [&_.metrics]:leading-5! [&_.metrics>*]:h-5! [&_.metrics_time]:hidden!"
            html={c.metrics} />
        )}
      </div>
      {b.tags.length > 0 && (
        <footer className="flex h-7 shrink-0 gap-1 overflow-hidden">
          {b.tags.map((tag) => (
            <TagPill key={tag} name={tag} style={marks[tag]} onClick={() => onTag(tag)} />
          ))}
        </footer>
      )}
    </article>
  );
});
