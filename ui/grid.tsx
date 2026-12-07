import { useVirtualizer } from "@tanstack/react-virtual";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { RenderedBookmark } from "../src/contracts.ts";
import { Icon, type Plugin, type TimelineProps } from "./feed.tsx";
import { typing } from "./keys.ts";
import { TagPill, type Tag } from "./tags.tsx";
import { cn } from "@/lib/utils";

const MIN = 240; // px, a tile's narrowest width
const GAP = 8; // px between tiles and around them, as `gap-2 p-2`
const BODY = 124; // px of a tile under its picture: padding, author line, two title lines, tag line
const NEAR_END = 1200; // px from the bottom at which the next page loads
const STEPS: Record<string, number> = { j: 1, ArrowRight: 1, k: -1, ArrowLeft: -1 }; // ArrowUp/Down move a row

// Plugins class their avatars and icons, so the card's first unclassed picture is its media (a video's poster too).
const picture = (html: string) => new DOMParser().parseFromString(html, "text/html").querySelector("img:not([class])")?.getAttribute("src");
const tile = (id: string) => document.querySelector<HTMLElement>(`article[data-id="${CSS.escape(id)}"]`);

/** The library as tiles, a sibling of the feed's Timeline: the same loaded items, selection and paging. */
export function BookmarkGrid({ t, edits, selected, marks, platform, onSelect, onClick, onTag, children }: TimelineProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const data = useMemo(() => t.items.map((b) => (edits[b.id] ? { ...b, ...edits[b.id] } : b)), [t.items, edits]);

  const cols = Math.max(1, Math.floor((width - GAP) / (MIN + GAP)));
  const rowHeight = Math.round(((width - GAP) / cols - 3 * GAP) * (9 / 16)) + BODY + GAP;
  const virtual = useVirtualizer({
    count: Math.ceil(data.length / cols),
    getScrollElement: () => scroller.current,
    estimateSize: () => rowHeight,
    // A new key function is what makes the virtualizer re-read every row's size, which follows the width.
    getItemKey: useCallback((i: number) => i, [rowHeight]),
    overscan: 2,
  });

  useLayoutEffect(() => {
    const s = scroller.current!;
    setWidth(s.clientWidth);
    const observer = new ResizeObserver(() => setWidth(s.clientWidth));
    observer.observe(s);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => void (scroller.current!.scrollTop = 0), [t.key]);
  // When the columns change (the reading pane opened or closed), the open or focused tile, else the top one, keeps its place on screen.
  const layout = useRef({ cols, rowHeight });
  const focused = useRef<string>(undefined);
  useLayoutEffect(() => {
    const was = layout.current;
    layout.current = { cols, rowHeight };
    if (was.cols === cols) return;
    const top = virtual.scrollOffset ?? 0;
    const keep = data.findIndex((b) => b.id === (selected ?? focused.current));
    const i = keep >= 0 ? keep : Math.floor(top / was.rowHeight) * was.cols;
    scroller.current!.scrollTop = Math.floor(i / cols) * rowHeight - (Math.floor(i / was.cols) * was.rowHeight - top);
    // The rows drawn before this scroll may have left the focused tile out; it gets focus back once it is drawn again.
    if (document.activeElement === document.body && focused.current) requestAnimationFrame(() => tile(focused.current!)?.focus({ preventScroll: true }));
  }, [cols, rowHeight]);
  useEffect(() => {
    if (virtual.getTotalSize() - (virtual.scrollOffset ?? 0) - scroller.current!.clientHeight < NEAR_END) t.more();
  });

  const keys = useRef<(e: KeyboardEvent) => void>(null);
  keys.current = (e) => {
    const el = e.target as HTMLElement;
    const step = STEPS[e.key] ?? { ArrowDown: cols, ArrowUp: -cols }[e.key];
    if ((!step && e.key !== "o") || e.metaKey || e.ctrlKey || e.altKey || typing(e)) return;
    const inGrid = el === document.body || scroller.current!.contains(el);
    if (e.key.startsWith("Arrow") && !inGrid) return; // arrows scroll the reading pane when focus is there
    e.preventDefault();
    const i = data.findIndex((b) => b.id === selected);
    if (!step) return void (i >= 0 && Object.assign(document.createElement("a"), { href: data[i]!.url, target: "_blank", rel: "noreferrer" }).click());
    const j = i < 0 ? 0 : Math.min(Math.max(i + step, 0), data.length - 1);
    if (!data[j]) return;
    virtual.scrollToIndex(Math.floor(j / cols));
    onSelect(data[j].id);
    if (el !== document.body) requestAnimationFrame(() => tile(data[j]!.id)?.focus({ preventScroll: true }));
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current!(e);
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  const rows = virtual.getVirtualItems();
  const first = (rows[0]?.index ?? 0) * cols;
  return (
    <div
      ref={scroller}
      className={cn(
        "h-full overflow-y-auto overscroll-contain [overflow-anchor:none]",
        // Narrows to the feed's column when the reading pane opens beside it (the pane only opens at this width).
        selected && "min-[1100px]:w-(--col) min-[1100px]:border-e",
      )}
    >
      {/* One grid of the rows in view, padded by the rows above and below, so a tile keeps its element (and focus) when the columns change. */}
      <div
        role="feed"
        aria-busy={t.loading}
        onFocus={(e) => (focused.current = (e.target as HTMLElement).closest("article")?.dataset.id)}
        className="grid gap-2 px-2"
        style={{
          paddingTop: (rows[0]?.start ?? 0) + GAP,
          paddingBottom: virtual.getTotalSize() - (rows.at(-1)?.end ?? 0) + GAP,
          gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
          gridAutoRows: rowHeight - GAP,
        }}
      >
        {data.slice(first, first + rows.length * cols).map((b, i) => (
          <Tile
            key={b.id}
            b={b}
            position={first + i + 1}
            selected={b.id === selected}
            marks={marks}
            platform={platform?.(b.plugin)}
            onClick={onClick}
            onTag={onTag}
          />
        ))}
      </div>
      {children}
    </div>
  );
}

type TileProps = {
  b: RenderedBookmark;
  position: number;
  selected: boolean;
  marks: Record<string, Tag>;
  platform?: Plugin;
  onClick(id: string): void;
  onTag(tag: string): void;
};

const Tile = memo(function Tile({ b, position, selected, marks, platform, onClick, onTag }: TileProps) {
  const src = useMemo(() => picture(b.html), [b.html]);
  const text = b.title ?? b.text.trim();
  return (
    <article
      data-id={b.id}
      tabIndex={0}
      aria-posinset={position}
      aria-setsize={-1}
      aria-current={selected || undefined}
      // The feed's row marks: the sidebar's selected surface, and half of it on hover.
      className="flex min-w-0 cursor-pointer flex-col gap-2 rounded-xl p-2 outline-none hover:bg-sidebar-accent/50 aria-current:bg-sidebar-accent focus-visible:not-aria-current:ring-2 focus-visible:not-aria-current:ring-ring"
      onClick={(e) => (e.target as Element).closest("button") || onClick(b.id)}
    >
      {src && <img src={src} alt="" loading="lazy" decoding="async" className="aspect-video w-full shrink-0 rounded-lg bg-muted object-cover outline outline-border -outline-offset-1" />}
      <div className="flex min-h-0 flex-1 flex-col gap-1">
        <div className="flex h-5 shrink-0 items-center gap-1.5 text-muted-foreground text-xs">
          {platform && <Icon plugin={platform} className="size-3.5" />}
          <span className="truncate">{b.author}</span>
        </div>
        {src ? (
          <p className="line-clamp-2 font-medium text-sm leading-5">{text}</p>
        ) : (
          // Without a picture the text takes its place, cut by a fade like a long post in the feed.
          <p className="min-h-0 flex-1 overflow-hidden whitespace-pre-line text-[15px] leading-6 [mask-image:linear-gradient(#000_calc(100%-2rem),transparent)]">{text}</p>
        )}
      </div>
      <footer className="flex h-7 shrink-0 gap-1 overflow-hidden">
        {b.tags.map((tag) => (
          <TagPill key={tag} name={tag} style={marks[tag]} onClick={() => onTag(tag)} />
        ))}
      </footer>
    </article>
  );
});
