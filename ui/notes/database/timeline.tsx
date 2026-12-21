import { ArrowLeftIcon, ArrowRightIcon, ChevronLeftIcon, ChevronRightIcon, ChevronsLeftIcon, ChevronsRightIcon, PlusIcon } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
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

// Days are counted from 1970-01-01 as whole numbers, so a bar's place and length are plain arithmetic.
const DAY = 86_400_000;
const utcDay = (y: number, m: number, d: number) => Math.round(Date.UTC(y, m, d) / DAY);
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
const WIDTH: Record<Zoom, number> = { week: 72, month: 36, quarter: 12, year: 3 };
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

type Span = { row: DbRow; from: number; to: number };
type Drag = { key: string; mode: "move" | "start" | "end"; x: number; delta: number };

/** Each row as a bar across the days from its start to its end, beside a column of names; bars of the database's own dates drag
 * to move and their ends to resize. */
export function Timeline(props: ViewProps) {
  const { view, columns, changeView } = props;
  const spec = timelineSpec(view, columns);
  const w = WIDTH[spec.zoom];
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
        return { row, from: Math.min(from, to), to: Math.max(from, to) };
      }),
    [props.rows, count, spec.start.id, spec.end?.id],
  );
  const dated = spans.filter((s): s is Span => "from" in s);
  const undated = useMemo(() => props.rows.filter((row) => dayOf(valueOf(row, spec.start.id)) === undefined), [props.rows, spec.start.id]);

  // The days drawn: every bar and today, with room either side, from the first of a month.
  const pad = Math.ceil(viewport.width / w) + 7;
  const lo = Math.max(today - REACH[spec.zoom], Math.min(today, ...dated.map((s) => s.from))) - pad;
  const hi = Math.min(today + REACH[spec.zoom], Math.max(today, ...dated.map((s) => s.to))) + pad;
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
  // Opens on today, and again when the scale changes.
  useLayoutEffect(() => {
    const el = scroller.current!;
    el.scrollLeft = x(today) - el.clientWidth / 3;
  }, [spec.zoom]);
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
      if (spec.zoom === "year") {
        if (date === 1 && month === 0) top.push({ at: day, label: String(d.getUTCFullYear()) });
        if (date === 1) bottom.push({ at: day, label: monthShort.format(d) });
      } else {
        if (date === 1) top.push({ at: day, label: monthName.format(d) });
        if (spec.zoom === "quarter") {
          if (d.getUTCDay() === 1) bottom.push({ at: day, label: String(date) });
        } else bottom.push({ at: day, label: String(date), strong: day === today, weekend: d.getUTCDay() === 0 || d.getUTCDay() === 6 });
      }
    }
    if (!top.length || top[0]!.at > from) top.unshift({ at: from, label: spec.zoom === "year" ? String(dateOf(from).getUTCFullYear()) : monthName.format(dateOf(from)) });
    return { top, bottom };
  }, [first, hi, spec.zoom, today, shown.left, shown.width]);

  const editable = (c: DbColumn | undefined) => !!c && !c.builtin;
  const moved = (s: Span) => {
    if (!drag || drag.key !== s.row.key) return s;
    const d = drag.delta;
    if (drag.mode === "move") return { ...s, from: s.from + d, to: s.to + d };
    if (drag.mode === "start") return { ...s, from: Math.min(s.from + d, s.to) };
    return { ...s, to: Math.max(s.to + d, s.from) };
  };
  const startDrag = (e: ReactPointerEvent, s: Span, mode: Drag["mode"]) => {
    // Moving the whole bar shifts both dates, so a read-only end (like Added) allows only its start to be dragged.
    if (e.button !== 0 || !editable(spec.start) || ((spec.end || mode !== "move") && !editable(spec.end))) return;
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
    if (next.from !== s.from || (!spec.end && next.to !== s.to)) props.setValue(s.row, spec.start, isoOf(spec.end ? next.from : next.from));
    if (spec.end && editable(spec.end) && next.to !== s.to) props.setValue(s.row, spec.end, isoOf(next.to));
  };

  const centre = dateOf(first + Math.floor((viewport.left + viewport.width / 2) / w));
  const tableShown = spec.table;

  return (
    <div className="grid gap-2">
      <div className="flex items-center gap-1 text-sm">
        <span className="font-medium">{spec.zoom === "year" ? centre.getUTCFullYear() : monthName.format(centre)}</span>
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
          <Pick className="w-28" label="Scale" value={spec.zoom} options={ZOOMS} onChange={(zoom) => changeView({ timeline: { start: spec.start.id, end: spec.end?.id, table: spec.table, zoom } })} />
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
          <div className="w-60 shrink-0 border-e" data-card-list>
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
            {(spec.zoom === "week" || spec.zoom === "month") &&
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
                  style={{ left: x(t.at) + (spec.zoom === "week" || spec.zoom === "month" ? 0 : 2), width: spec.zoom === "week" || spec.zoom === "month" ? w : undefined }}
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
                      "group/bar absolute z-[1] flex cursor-pointer items-center overflow-visible rounded-md border px-2 text-sm shadow-xs hover:border-foreground/20",
                      CARD_BG,
                      editable(spec.start) && "cursor-grab",
                      active && "cursor-grabbing border-foreground/30",
                    )}
                    style={{ left, width: Math.max(width, 8), top, height: ROW - 8 }}
                    onPointerDown={(e) => startDrag(e, original, "move")}
                    onPointerMove={onMove}
                    onPointerUp={() => (drag ? endDrag(original) : props.open(original.row))}
                  >
                    <span className="pointer-events-none truncate">{rowName(s.row)}</span>
                    {editable(spec.start) && spec.end && editable(spec.end) && (
                      <>
                        {(["start", "end"] as const).map((edge) => (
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
