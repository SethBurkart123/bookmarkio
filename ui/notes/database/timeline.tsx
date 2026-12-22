import { ArrowLeftIcon, ArrowRightIcon, ChevronLeftIcon, ChevronRightIcon, ChevronsLeftIcon, ChevronsRightIcon, PlusIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { DbView } from "../../../src/contracts.ts";
import { valueOf, type DbColumn, type DbRow } from "../../../src/database.ts";
import type { ViewProps } from "./database.tsx";
import { BUTTON, Pick } from "./settings.tsx";
import { LoadMore } from "./cards.tsx";
import { RowColors, RowTitle, rowName, CARD_BG, ROW_BG, tinted } from "./table.tsx";
import { Button } from "@/components/fluid/button";
import { DropdownContent, DropdownMenu, DropdownTrigger } from "@/components/fluid/dropdown";
import { MenuItem } from "@/components/fluid/menu-item";
import { cn } from "@/lib/utils";
import { useAction } from "../../shortcuts.ts";

// Days are counted from 1970-01-01 as whole numbers, so a bar's place and length are plain arithmetic.
const DAY = 86_400_000;
// setUTCFullYear, since Date.UTC reads a year under 100 as 1900 and up.
const utcDay = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(2000, m, d));
  t.setUTCFullYear(y);
  return Math.round(t.getTime() / DAY);
};
/** A date property's day: "2026-03-17" as written, or a timestamp on the day it falls in here. */
export function dayOf(v: unknown): number | undefined {
  if (typeof v !== "string" || !v) return undefined;
  const plain = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (plain) return utcDay(Number(plain[1]), Number(plain[2]) - 1, Number(plain[3]));
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : utcDay(d.getFullYear(), d.getMonth(), d.getDate());
}
const dateOf = (day: number) => new Date(day * DAY);
const isoOf = (day: number) => dateOf(day).toISOString().slice(0, 10);
const now = () => {
  const d = new Date();
  return utcDay(d.getFullYear(), d.getMonth(), d.getDate());
};
const monthName = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
const monthShort = new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" });
const dayMonth = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", timeZone: "UTC" });

export type Zoom = NonNullable<NonNullable<DbView["timeline"]>["zoom"]>;
const STEP = 100;
/** Pixels a day takes at each scale; zooming moves smoothly between and past them. */
const WIDTH: Record<Zoom, number> = { week: 72, month: 36, quarter: 12, year: 3 };
const MIN_W = 1.25; // narrower and the months along the bottom run into each other
const MAX_W = 160;
/** The scale whose labels fit a day this wide: the switch sits halfway between two scales' widths, on a log scale. */
const levelOf = (w: number): Zoom => (w >= 51 ? "week" : w >= 21 ? "month" : w >= 6 ? "quarter" : "year");
const KEY_STEP = 1.5;
/** How far either side of today the scale reaches at most, in days: a date in year 9999 would otherwise make it millions of pixels wide. */
const REACH: Record<Zoom, number> = { week: 2 * 365, month: 4 * 365, quarter: 10 * 365, year: 60 * 365 };
const ZOOMS: { value: Zoom; label: string }[] = [
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "quarter", label: "Quarter" },
  { value: "year", label: "Year" },
];
const ROW = 36;
const HEAD = 56;

/** The view's start and end properties: its own pick, else the database's first date property (and its second as the end), else Added. */
export function timelineSpec(view: DbView, columns: DbColumn[]) {
  const dates = columns.filter((c) => c.type === "date");
  const own = dates.filter((c) => !c.builtin);
  const start = dates.find((c) => c.id === view.timeline?.start) ?? own[0] ?? dates.find((c) => c.id === "saved")!;
  const end = view.timeline ? dates.find((c) => c.id === view.timeline!.end) : own[1];
  return { start, end: end?.id === start.id ? undefined : end, zoom: view.timeline?.zoom ?? "month", table: view.timeline?.table ?? true };
}

// flip: the row's start date is after its end date, so the bar's left edge is its end date.
type Span = { row: DbRow; from: number; to: number; flip?: boolean };
type Drag = { key: string; mode: "move" | "start" | "end"; x: number; delta: number };

/** Each row as a bar across the days from its start to its end, beside a column of names; bars of the database's own dates drag
 * to move and their ends to resize. */
export function Timeline(props: ViewProps) {
  const { view, columns, changeView } = props;
  const spec = timelineSpec(view, columns);
  // The width of a day: the view's scale when it opens, then wherever pinching, Ctrl/⌘/⌥ + scroll or the zoom keys take it.
  // Only picking a scale saves; zooming is like scrolling and stays with this visit.
  const [w, setW] = useState(WIDTH[spec.zoom]);
  const level = levelOf(w);
  const today = now();
  const scroller = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ left: 0, width: 800 });
  const [drag, setDrag] = useState<Drag>();
  // Rows a page at a time: the names and bars of thousands of rows would all be drawn at once otherwise.
  const [count, setCount] = useState(STEP);

  const spans = useMemo(
    () =>
      props.rows.slice(0, count).map((row): Span | { row: DbRow } => {
        const from = dayOf(valueOf(row, spec.start.id));
        if (from === undefined) return { row };
        const to = spec.end ? (dayOf(valueOf(row, spec.end.id)) ?? from) : from;
        return { row, from: Math.min(from, to), to: Math.max(from, to), flip: from > to };
      }),
    [props.rows, count, spec.start.id, spec.end?.id],
  );
  const dated = spans.filter((s): s is Span => "from" in s);
  const undated = useMemo(() => props.rows.filter((row) => dayOf(valueOf(row, spec.start.id)) === undefined), [props.rows, spec.start.id]);

  // The days drawn: every bar and today, with room either side, from the first of a month.
  const pad = Math.ceil(viewport.width / w) + 7;
  const lo = Math.max(today - REACH[level], Math.min(today, ...dated.map((s) => s.from))) - pad;
  const hi = Math.min(today + REACH[level], Math.max(today, ...dated.map((s) => s.to))) + pad;
  const first = (() => {
    const d = dateOf(lo);
    return utcDay(d.getUTCFullYear(), d.getUTCMonth(), 1);
  })();
  const days = hi - first + 1;
  const x = (day: number) => (day - first) * w;
  // A bar reaching past the scale is drawn to its edge.
  const clampDay = (day: number) => Math.min(Math.max(day, first), hi);
  const shown = { left: Math.floor(viewport.left / (w * 31)) * w * 31, width: viewport.width };

  useLayoutEffect(() => {
    const el = scroller.current!;
    const read = () => setViewport({ left: el.scrollLeft, width: el.clientWidth });
    read();
    const o = new ResizeObserver(read);
    o.observe(el);
    return () => o.disconnect();
  }, []);
  // Opens on today.
  useLayoutEffect(() => {
    const el = scroller.current!;
    el.scrollLeft = x(today) - el.clientWidth / 3;
  }, []);

  // Zooming keeps the day under the pointer (or the middle, for keys and the menu) where it is: once the new width has drawn,
  // the scroll moves so that day sits `px` from the left again.
  const geometry = useRef({ first, w });
  geometry.current = { first, w };
  const anchor = useRef<{ day: number; px: number }>(undefined);
  const animation = useRef(0);
  const dayAt = (px: number) => geometry.current.first + (scroller.current!.scrollLeft + px) / geometry.current.w;
  const clampW = (n: number) => Math.min(MAX_W, Math.max(MIN_W, n));
  // The scale starts earlier or later when rows arrive or change (it starts a little before the first bar): the same days
  // stay in view.
  const placed = useRef({ first, w });
  useLayoutEffect(() => {
    const el = scroller.current!;
    const a = anchor.current;
    if (a && placed.current.w !== w) el.scrollLeft = (a.day - first) * w - a.px;
    else if (placed.current.first !== first) el.scrollLeft += (placed.current.first - first) * w;
    placed.current = { first, w };
  }, [w, first]);
  /** Straight to a width, for gestures, which already move a little each frame. */
  const zoomBy = (factor: number, px: number) => {
    cancelAnimationFrame(animation.current);
    anchor.current = { day: dayAt(px), px };
    setW((current) => clampW(current * factor));
  };
  /** Eases to a width over a few frames, for keys and the menu, which jump a whole step. */
  const zoomTo = (target: number, px = scroller.current!.clientWidth / 2) => {
    cancelAnimationFrame(animation.current);
    anchor.current = { day: dayAt(px), px };
    const from = Math.log(geometry.current.w);
    const to = Math.log(clampW(target));
    const started = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, (t - started) / 160);
      const eased = 1 - (1 - k) ** 3;
      setW(Math.exp(from + (to - from) * eased));
      if (k < 1) animation.current = requestAnimationFrame(step);
    };
    animation.current = requestAnimationFrame(step);
  };
  useEffect(() => () => cancelAnimationFrame(animation.current), []);

  // The scale picked here or on another device: zoom to it around the middle.
  const savedZoom = useRef(spec.zoom);
  useEffect(() => {
    if (savedZoom.current === spec.zoom) return;
    savedZoom.current = spec.zoom;
    zoomTo(WIDTH[spec.zoom]);
  }, [spec.zoom]);
  const pickZoom = (zoom: Zoom) => {
    zoomTo(WIDTH[zoom]);
    if (zoom === spec.zoom) return;
    savedZoom.current = zoom;
    changeView({ timeline: { start: spec.start.id, end: spec.end?.id, table: spec.table, zoom } });
  };
  useAction("zoom-in", () => zoomTo(geometry.current.w * KEY_STEP));
  useAction("zoom-out", () => zoomTo(geometry.current.w / KEY_STEP));
  useAction("zoom-reset", () => zoomTo(WIDTH[spec.zoom]));

  // Pinching a trackpad arrives as a wheel event with ctrlKey set (Safari sends gesture events instead); Ctrl, ⌘ or ⌥ with a
  // mouse wheel zooms the same way. Listened to directly, as React's wheel listener can't stop the page from zooming.
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = root.current!;
    const anchorPx = (clientX: number) => {
      const box = scroller.current!.getBoundingClientRect();
      return clientX >= box.left && clientX <= box.right ? clientX - box.left : box.width / 2;
    };
    let pending = 1;
    let px = 0;
    let frame = 0;
    const flush = () => {
      frame = 0;
      zoomBy(pending, px);
      pending = 1;
    };
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey || e.altKey)) return;
      e.preventDefault();
      // A pinch moves a few pixels an event, a mouse wheel a hundred: capped, so one notch is a modest step.
      const delta = Math.max(-40, Math.min(40, (e.deltaY || e.deltaX) * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1)));
      pending *= Math.exp(-delta * 0.01);
      px = anchorPx(e.clientX);
      frame ||= requestAnimationFrame(flush);
    };
    let scale = 1;
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      scale = 1;
    };
    const onGestureChange = (e: Event) => {
      const g = e as Event & { scale: number; clientX: number };
      e.preventDefault();
      pending *= g.scale / scale;
      scale = g.scale;
      px = anchorPx(g.clientX);
      frame ||= requestAnimationFrame(flush);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", onGestureStart);
    el.addEventListener("gesturechange", onGestureChange);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", onGestureStart);
      el.removeEventListener("gesturechange", onGestureChange);
    };
  }, []);
  const scrollTo = (day: number, smooth = true) => scroller.current!.scrollTo({ left: x(day) - scroller.current!.clientWidth / 3, behavior: smooth ? "smooth" : "auto" });
  const page = (dir: 1 | -1) => scroller.current!.scrollBy({ left: dir * scroller.current!.clientWidth * 0.8, behavior: "smooth" });

  // Months (or years) along the top, and days (or weeks, or months) under them.
  const ticks = useMemo(() => {
    const top: { at: number; label: string }[] = [];
    const bottom: { at: number; label: string; strong?: boolean; weekend?: boolean }[] = [];
    // Only the days around what's on screen: a scale years long would otherwise draw thousands of labels.
    const from = Math.max(first, first + Math.floor(shown.left / w) - 62);
    const to = Math.min(hi, from + Math.ceil(shown.width / w) + 124);
    for (let day = from; day <= to; day++) {
      const d = dateOf(day);
      const date = d.getUTCDate();
      const month = d.getUTCMonth();
      if (level === "year") {
        if (date === 1 && month === 0) top.push({ at: day, label: String(d.getUTCFullYear()) });
        if (date === 1) bottom.push({ at: day, label: monthShort.format(d) });
      } else {
        if (date === 1) top.push({ at: day, label: monthName.format(d) });
        if (level === "quarter") {
          if (d.getUTCDay() === 1) bottom.push({ at: day, label: String(date) });
        } else bottom.push({ at: day, label: String(date), strong: day === today, weekend: d.getUTCDay() === 0 || d.getUTCDay() === 6 });
      }
    }
    if (!top.length || top[0]!.at > from) top.unshift({ at: from, label: level === "year" ? String(dateOf(from).getUTCFullYear()) : monthName.format(dateOf(from)) });
    return { top, bottom };
  }, [first, hi, w, level, today, shown.left, shown.width]);

  const editable = (c: DbColumn | undefined) => !!c && !c.builtin;
  // Moving the whole bar shifts both dates, so it needs both editable; each end resizes on its own date alone, so with a
  // read-only end (like Added) the start can still be dragged.
  // The bar's left edge is the start date, or the end date when the row has them the wrong way round.
  const edgeOf = (s: Span, mode: "start" | "end") => ((mode === "start") !== !!s.flip ? spec.start : spec.end);
  const can = (mode: Drag["mode"], s?: Span) =>
    mode === "move" ? editable(spec.start) && (!spec.end || editable(spec.end)) : !!spec.end && editable(s ? edgeOf(s, mode) : mode === "start" ? spec.start : spec.end);
  const moved = (s: Span) => {
    if (!drag || drag.key !== s.row.key) return s;
    const d = drag.delta;
    if (drag.mode === "move") return { ...s, from: s.from + d, to: s.to + d };
    if (drag.mode === "start") return { ...s, from: Math.min(s.from + d, s.to) };
    return { ...s, to: Math.max(s.to + d, s.from) };
  };
  const startDrag = (e: ReactPointerEvent, s: Span, mode: Drag["mode"]) => {
    // A finger on a bar scrolls the timeline or opens the row, whose dates can be set there.
    if (e.button !== 0 || e.pointerType === "touch" || !can(mode, s)) return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    setDrag({ key: s.row.key, mode, x: e.clientX, delta: 0 });
  };
  const onMove = (e: ReactPointerEvent) => drag && setDrag({ ...drag, delta: Math.round((e.clientX - drag.x) / w) });
  const endDrag = (s: Span) => {
    if (!drag) return;
    const next = moved(s);
    setDrag(undefined);
    if (!drag.delta) return props.open(s.row);
    if (!spec.end) {
      if (next.from !== s.from) props.setValue(s.row, spec.start, isoOf(next.from));
      return;
    }
    // Each date takes the edge it sits on: the left one, or the right one when the row's start is after its end.
    const [start, end, wasStart, wasEnd] = s.flip ? [next.to, next.from, s.to, s.from] : [next.from, next.to, s.from, s.to];
    if (start !== wasStart && editable(spec.start)) props.setValue(s.row, spec.start, isoOf(start));
    if (end !== wasEnd && editable(spec.end)) props.setValue(s.row, spec.end, isoOf(end));
  };

  const centre = dateOf(first + Math.floor((viewport.left + viewport.width / 2) / w));
  const tableShown = spec.table;

  return (
    <div ref={root} className="grid gap-2">
      <div className="flex items-center gap-1 text-sm max-sm:flex-wrap">
        <span className="font-medium">{level === "year" ? centre.getUTCFullYear() : monthName.format(centre)}</span>
        <div className="ms-auto flex items-center gap-1">
          {undated.length > 0 && (
            <DropdownMenu>
              <DropdownTrigger render={<Button variant="ghost" size="compact" className={cn(BUTTON, "text-muted-foreground")} />}>No date ({undated.length})</DropdownTrigger>
              <DropdownContent align="end" className="max-h-80 w-64 overflow-y-auto">
                {undated.map((row, i) => (
                  <MenuItem key={row.key} index={i} label={rowName(row)} onSelect={() => props.open(row)} />
                ))}
              </DropdownContent>
            </DropdownMenu>
          )}
          <Pick className="w-28" label="Scale" value={level} options={ZOOMS} onChange={pickZoom} />
          <Button variant="ghost" size="icon-compact" aria-label="Earlier" onClick={() => page(-1)}>
            <ChevronLeftIcon />
          </Button>
          <Button variant="ghost" size="compact" className={BUTTON} onClick={() => scrollTo(today)}>
            Today
          </Button>
          <Button variant="ghost" size="icon-compact" aria-label="Later" onClick={() => page(1)}>
            <ChevronRightIcon />
          </Button>
        </div>
      </div>
      <div className={cn("flex min-w-0 border-t", tinted(props.view))}>
        <RowColors {...props} />
        {tableShown && (
          <div className="w-60 shrink-0 border-e max-sm:w-32" data-card-list>
            <div className="flex items-end justify-between border-b px-2 pb-2 text-muted-foreground text-sm" style={{ height: HEAD }}>
              <span>Name</span>
              <Button variant="ghost" size="icon-xs" aria-label="Hide the names" onClick={() => changeView({ timeline: { start: spec.start.id, end: spec.end?.id, zoom: spec.zoom, table: false } })}>
                <ChevronsLeftIcon />
              </Button>
            </div>
            {spans.map(({ row }) => (
              <button
                key={row.key}
                type="button"
                data-card
                data-row-id={row.key}
                className={cn("flex w-full items-center border-b px-2 text-left text-sm hover:bg-accent", ROW_BG)}
                style={{ height: ROW }}
                onClick={() => props.open(row)}
              >
                <RowTitle row={row} ctx={props.ctx} className="min-w-0" />
              </button>
            ))}
            <button type="button" className="flex w-full items-center gap-2 px-2 text-muted-foreground text-sm hover:bg-accent hover:text-foreground" style={{ height: ROW }} onClick={() => props.newPage(editable(spec.start) ? { [spec.start.id]: isoOf(today) } : undefined)}>
              <PlusIcon className="size-4" /> New
            </button>
          </div>
        )}
        <div className="relative min-w-0 flex-1">
        <div ref={scroller} className="relative overflow-x-auto" onScroll={(e) => setViewport({ left: e.currentTarget.scrollLeft, width: e.currentTarget.clientWidth })}>
          {!tableShown && (
            <Button variant="ghost" size="icon-xs" aria-label="Show the names" className="sticky start-1 top-1 z-20 bg-background" onClick={() => changeView({ timeline: { start: spec.start.id, end: spec.end?.id, zoom: spec.zoom, table: true } })}>
              <ChevronsRightIcon />
            </Button>
          )}
          <div className="relative" style={{ width: days * w, height: HEAD + (spans.length + 1) * ROW, marginTop: tableShown ? 0 : -24 }}>
            {/* Weekends, shaded, and today's line, under everything. */}
            {(level === "week" || level === "month") &&
              ticks.bottom.filter((t) => t.weekend).map((t) => <div key={t.at} className="absolute bottom-0 bg-muted/48" style={{ left: x(t.at), width: w, top: HEAD }} />)}
            <div className="absolute bottom-0 w-px bg-brand" style={{ left: x(today) + w / 2, top: HEAD - 8 }} />
            {/* The scale. */}
            <div className="sticky top-0 z-10 border-b bg-background" style={{ height: HEAD }}>
              {ticks.top.map((t) => (
                <span key={t.at} className="absolute top-1.5 whitespace-nowrap ps-2 font-medium text-sm" style={{ left: x(t.at) }}>
                  {t.label}
                </span>
              ))}
              {ticks.bottom.map((t) => (
                <span
                  key={t.at}
                  className={cn("absolute bottom-1.5 text-center text-muted-foreground text-xs tabular-nums", t.strong && "rounded-full bg-brand font-medium text-white")}
                  style={{ left: x(t.at) + (level === "week" || level === "month" ? 0 : 2), width: level === "week" || level === "month" ? w : undefined }}
                >
                  {t.label}
                </span>
              ))}
            </div>
            {spans.map((original, i) => {
              if (!("from" in original)) return null;
              const s = moved(original);
              const left = x(clampDay(s.from));
              const width = (clampDay(s.to) - clampDay(s.from) + 1) * w;
              const top = HEAD + i * ROW + 4;
              const active = drag?.key === s.row.key;
              return (
                <div key={s.row.key}>
                  <div
                    data-card
                    data-row-id={s.row.key}
                    className={cn(
                      "group/bar absolute z-[1] flex cursor-pointer items-center overflow-visible rounded-md border px-2 text-sm shadow-xs outline-none hover:border-foreground/20 focus-visible:ring-2 focus-visible:ring-ring",
                      CARD_BG,
                      can("move") && "cursor-grab",
                      active && "cursor-grabbing border-foreground/30",
                    )}
                    style={{ left, width: Math.max(width, 8), top, height: ROW - 8 }}
                    onPointerDown={(e) => startDrag(e, original, "move")}
                    onPointerMove={onMove}
                    onPointerUp={() => (drag ? endDrag(original) : props.open(original.row))}
                    // Opens from the keyboard too, as the names column does, which may be hidden.
                    role="button"
                    tabIndex={0}
                    aria-label={rowName(s.row)}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter" && e.key !== " ") return;
                      e.preventDefault();
                      props.open(original.row);
                    }}
                  >
                    <span className="pointer-events-none truncate">{rowName(s.row)}</span>
                    {spec.end && (
                      <>
                        {(["start", "end"] as const).filter((edge) => can(edge, original)).map((edge) => (
                          <span
                            key={edge}
                            className={cn("absolute inset-y-0 w-2 cursor-ew-resize", edge === "start" ? "-start-1" : "-end-1")}
                            onPointerDown={(e) => startDrag(e, original, edge)}
                            onPointerMove={(e) => (e.stopPropagation(), onMove(e))}
                            onPointerUp={(e) => (e.stopPropagation(), endDrag(original))}
                          />
                        ))}
                      </>
                    )}
                    {active && drag.mode !== "move" && (
                      <span className="pointer-events-none absolute top-1/2 -translate-y-1/2 whitespace-nowrap rounded-md bg-popover px-1.5 py-0.5 text-popover-foreground text-xs shadow-md" style={drag.mode === "end" ? { left: "calc(100% + 8px)" } : { right: "calc(100% + 8px)" }}>
                        {dayMonth.format(dateOf(drag.mode === "end" ? s.to : s.from))}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        {/* Arrows to bars out of sight sit in a layer that doesn't scroll, pinned to the visible edges, so they never trail the scroll. */}
        <div className="pointer-events-none absolute inset-x-0 top-0">
          {spans.map((original, i) => {
            if (!("from" in original)) return null;
            const left = x(clampDay(original.from));
            const width = (clampDay(original.to) - clampDay(original.from) + 1) * w;
            const off = left + width < viewport.left ? "before" : left > viewport.left + viewport.width ? "after" : undefined;
            if (!off) return null;
            return (
              <button
                key={original.row.key}
                type="button"
                aria-label={`Go to ${rowName(original.row)}`}
                className={cn("pointer-events-auto absolute z-10 flex size-6 items-center justify-center rounded-md border bg-background text-muted-foreground shadow-xs hover:text-foreground", off === "before" ? "start-1" : "end-1")}
                style={{ top: HEAD + i * ROW + 6 }}
                onClick={() => scrollTo(clampDay(original.from))}
              >
                {off === "before" ? <ArrowLeftIcon className="size-3.5" /> : <ArrowRightIcon className="size-3.5" />}
              </button>
            );
          })}
        </div>
        </div>
      </div>
      <LoadMore left={props.rows.length - count} step={STEP} onMore={() => setCount((c) => c + STEP)} />
    </div>
  );
}
