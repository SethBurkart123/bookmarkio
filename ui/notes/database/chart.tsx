import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { chartData, type DbColumn } from "../../../src/database.ts";
import type { ViewProps } from "./database.tsx";
import { optionLabel } from "./values.tsx";
import { cn } from "@/lib/utils";

// The categorical slots in their fixed order, stepped for each theme (validated for adjacent pairs); a ninth value folds into Other.
const SLOTS = [
  "fill-[#257de0] dark:fill-[#338ced]",
  "fill-[#f47230] dark:fill-[#e76624]",
  "fill-[#00b894] dark:fill-[#00a888]",
  "fill-[#f2a600] dark:fill-[#d28e05]",
  "fill-[#ee7fac] dark:fill-[#e24d8b]",
  "fill-[#008a17] dark:fill-[#0aac23]",
  "fill-[#6a4ce2] dark:fill-[#9887ef]",
  "fill-[#ec4647] dark:fill-[#eb6263]",
];
const SERIES = SLOTS[0]!;
const LINE = "stroke-[#257de0] dark:stroke-[#338ced]";
const HEIGHT = 280;
const PAD = { top: 20, right: 12, bottom: 44, left: 44 };
const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

/** Round steps for the axis, about four of them, from 0 (or below the least value, when one is negative) up past the largest. */
function ticks(min: number, max: number) {
  const lo = Math.min(0, min);
  const hi = Math.max(0, max);
  const raw = (hi - lo) / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  // Values too close together (or too tiny) for steps of their own: a plain 0 to 1, or around the one value.
  if (!step || !Number.isFinite(step) || step <= 0) return hi > lo ? [lo, hi] : [0, 1];
  const out: number[] = [];
  const first = Math.floor(lo / step + 1e-9);
  // Counted in whole steps, so a tick is never rounded onto its neighbour; only its label is rounded.
  for (let i = first; i * step < hi + step * 0.999 && out.length < 20; i++) out.push(i * step);
  return out;
}

/** The view's rows as a chart: a column, a point or a slice for each value of x, counting rows or totalling a number. */
export function Chart(props: ViewProps) {
  const { view, columns, ctx } = props;
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [hover, setHover] = useState<number>();
  useLayoutEffect(() => {
    const el = box.current!;
    setWidth(el.clientWidth);
    const o = new ResizeObserver(() => setWidth(el.clientWidth));
    o.observe(el);
    return () => o.disconnect();
  }, []);
  const spec = view.chart ?? { type: "bar" as const, x: "platform" };
  const x = columns.find((c) => c.id === spec.x) ?? columns.find((c) => c.id === "type")!;
  const y = spec.y && columns.find((c) => c.id === spec.y!.property);
  const data = useMemo(() => {
    const points = chartData(props.rows, x, spec.y && y ? spec.y : undefined, view.hiddenGroups).map((d) => ({ ...d, label: optionLabel(x, d.key, ctx) }));
    // Dates read left to right, oldest first.
    return x.type === "date" ? points.toReversed() : points;
  }, [props.rows, x, y, spec.y, view.hiddenGroups, ctx]);

  return (
    <div ref={box} className="py-2">
      {!data.some((d) => d.value) ? (
        <p className="py-10 text-center text-muted-foreground text-sm">Nothing to chart yet.</p>
      ) : spec.type === "donut" || spec.type === "pie" ? (
        <Donut data={data} hover={hover} setHover={setHover} hole={spec.type === "donut"} />
      ) : spec.type === "hbar" ? (
        <Rows data={data} hover={hover} setHover={setHover} />
      ) : (
        <Axes data={data} width={width} kind={spec.type} hover={hover} setHover={setHover} x={x} />
      )}
    </div>
  );
}

type Point = { key: string; label: string; value: number };

function Tip({ point, at }: { point: Point; at: { left: number; top: number } }) {
  return (
    <div className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-md border bg-popover px-2 py-1 text-popover-foreground text-xs shadow-md" style={at}>
      <span className="text-muted-foreground">{point.label}</span> <span className="font-medium tabular-nums">{full.format(point.value)}</span>
    </div>
  );
}

function Axes({ data, width, kind, hover, setHover, x }: { data: Point[]; width: number; kind: "bar" | "line" | "area"; hover?: number; setHover(i?: number): void; x: DbColumn }) {
  const line = kind !== "bar";
  const steps = ticks(Math.min(...data.map((d) => d.value)), Math.max(...data.map((d) => d.value)));
  const bottom = steps[0]!;
  const top = steps.at(-1)!;
  const w = Math.max(width, 200);
  const plotW = w - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const band = plotW / data.length;
  const barW = Math.min(24, band * 0.6);
  const cx = (i: number) => PAD.left + band * i + band / 2;
  const cy = (v: number) => PAD.top + plotH - ((v - bottom) / (top - bottom)) * plotH;
  // Labels along x: every one when they fit, else every nth.
  const every = Math.max(1, Math.ceil(data.length / Math.max(1, Math.floor(plotW / 72))));
  const path = data.map((d, i) => `${i ? "L" : "M"}${cx(i)},${cy(d.value)}`).join(" ");
  return (
    <div className="relative" onPointerLeave={() => setHover(undefined)}>
      <svg width={w} height={HEIGHT} role="img" aria-label={`Chart of ${data.length} ${x.name.toLowerCase()} values`} className="block overflow-visible">
        {steps.map((t, i) => (
          <g key={i}>
            <line x1={PAD.left} x2={w - PAD.right} y1={cy(t)} y2={cy(t)} className="stroke-border" strokeWidth={1} />
            <text x={PAD.left - 8} y={cy(t)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-xs tabular-nums">
              {Math.abs(t) >= 10000 ? compact.format(t) : t && Math.abs(t) < 0.01 ? t.toPrecision(2) : full.format(t)}
            </text>
          </g>
        ))}
        {data.map((d, i) =>
          i % every ? null : (
            <text key={d.key} x={cx(i)} y={HEIGHT - PAD.bottom + 16} textAnchor="middle" className="fill-muted-foreground text-xs">
              {d.label.length > 14 ? `${d.label.slice(0, 13)}…` : d.label}
            </text>
          ),
        )}
        {line ? (
          <>
            {kind === "area" && <path d={`${path} L${cx(data.length - 1)},${cy(0)} L${cx(0)},${cy(0)} Z`} className={cn(SERIES, "opacity-16")} />}
            <path d={path} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className={LINE} />
            {data.map((d, i) => (
              <circle key={d.key} cx={cx(i)} cy={cy(d.value)} r={hover === i ? 5 : 4} strokeWidth={2} className={cn(SERIES, "stroke-background")} />
            ))}
          </>
        ) : (
          data.map((d, i) => {
            const h = Math.abs(cy(0) - cy(d.value));
            const r = Math.min(4, h, barW / 2);
            const x0 = cx(i) - barW / 2;
            const y0 = cy(d.value);
            // Rounded at the data end (the top, or the bottom of a negative bar), square at the zero line.
            const bar =
              d.value >= 0
                ? `M${x0},${y0 + h} V${y0 + r} Q${x0},${y0} ${x0 + r},${y0} H${x0 + barW - r} Q${x0 + barW},${y0} ${x0 + barW},${y0 + r} V${y0 + h} Z`
                : `M${x0},${y0 - h} V${y0 - r} Q${x0},${y0} ${x0 + r},${y0} H${x0 + barW - r} Q${x0 + barW},${y0} ${x0 + barW},${y0 - r} V${y0 - h} Z`;
            return <path key={d.key} d={bar} className={cn(SERIES, hover !== undefined && hover !== i && "opacity-60")} />;
          })
        )}
        {/* Hit areas wider than the marks. */}
        {data.map((d, i) => (
          <rect key={d.key} x={PAD.left + band * i} y={PAD.top} width={band} height={plotH} fill="transparent" onPointerEnter={() => setHover(i)} />
        ))}
      </svg>
      {hover !== undefined && data[hover] && <Tip point={data[hover]} at={{ left: cx(hover), top: cy(data[hover].value) - 8 }} />}
    </div>
  );
}

function Donut({ data, hover, setHover, hole }: { data: Point[]; hover?: number; setHover(i?: number): void; hole: boolean }) {
  // Eight slots; the rest fold into Other.
  const sorted = data.filter((d) => d.value > 0).toSorted((a, b) => b.value - a.value);
  const slices = sorted.length > 8 ? [...sorted.slice(0, 7), { key: "\0other", label: "Other", value: sorted.slice(7).reduce((s, d) => s + d.value, 0) }] : sorted;
  const total = slices.reduce((s, d) => s + d.value, 0);
  const R = 110;
  const r = hole ? 70 : 0;
  const size = 2 * R + 8;
  let angle = -Math.PI / 2;
  const arcs = slices.map((d) => {
    const a0 = angle;
    const a1 = (angle += (d.value / total) * Math.PI * 2);
    const gap = slices.length > 1 ? 0.01 : 0; // the surface gap between slices
    const p = (a: number, rad: number) => `${size / 2 + rad * Math.cos(a)},${size / 2 + rad * Math.sin(a)}`;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const s = a0 + gap;
    const e = Math.max(s, a1 - gap);
    if (slices.length === 1)
      return hole
        ? `M${p(0, R)} A${R},${R} 0 1 1 ${p(Math.PI, R)} A${R},${R} 0 1 1 ${p(0, R)} M${p(0, r)} A${r},${r} 0 1 0 ${p(Math.PI, r)} A${r},${r} 0 1 0 ${p(0, r)} Z`
        : `M${p(0, R)} A${R},${R} 0 1 1 ${p(Math.PI, R)} A${R},${R} 0 1 1 ${p(0, R)} Z`;
    return hole
      ? `M${p(s, R)} A${R},${R} 0 ${large} 1 ${p(e, R)} L${p(e, r)} A${r},${r} 0 ${large} 0 ${p(s, r)} Z`
      : `M${size / 2},${size / 2} L${p(s, R)} A${R},${R} 0 ${large} 1 ${p(e, R)} Z`;
  });
  const shown = hover !== undefined ? slices[hover] : undefined;
  return (
    <div className="flex flex-wrap items-center gap-6" onPointerLeave={() => setHover(undefined)}>
      <svg width={size} height={size} role="img" aria-label={`${hole ? "Donut" : "Pie"} chart of ${slices.length} values`} className="shrink-0">
        {arcs.map((d, i) => (
          <path key={slices[i]!.key} d={d} fillRule="evenodd" className={cn(SLOTS[i], hover !== undefined && hover !== i && "opacity-60")} onPointerEnter={() => setHover(i)} />
        ))}
        {hole && (
          <>
            <text x={size / 2} y={size / 2} textAnchor="middle" dy="-0.2em" className="fill-foreground font-medium text-lg tabular-nums">
              {full.format(shown?.value ?? total)}
            </text>
            <text x={size / 2} y={size / 2} textAnchor="middle" dy="1.3em" className="fill-muted-foreground text-xs">
              {shown ? (shown.label.length > 16 ? `${shown.label.slice(0, 15)}…` : shown.label) : "Total"}
            </text>
          </>
        )}
      </svg>
      <ul className="grid gap-1.5 text-sm">
        {slices.map((d, i) => (
          <li key={d.key} className="flex items-center gap-2" onPointerEnter={() => setHover(i)}>
            <svg width="10" height="10" aria-hidden className="shrink-0">
              <rect width="10" height="10" rx="2" className={SLOTS[i]} />
            </svg>
            <span className="truncate">{d.label}</span>
            <span className="ms-auto ps-4 text-muted-foreground tabular-nums">{full.format(d.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Horizontal bars: a line for each value, its label, its bar and its number, for long labels or many values. */
function Rows({ data, hover, setHover }: { data: Point[]; hover?: number; setHover(i?: number): void }) {
  const max = Math.max(...data.map((d) => Math.abs(d.value)), 1);
  const negative = data.some((d) => d.value < 0);
  return (
    <ul className="grid max-w-3xl gap-1.5 text-sm" onPointerLeave={() => setHover(undefined)}>
      {data.map((d, i) => (
        <li key={d.key} className="grid grid-cols-[minmax(6rem,12rem)_1fr_auto] items-center gap-3" onPointerEnter={() => setHover(i)}>
          <span className="truncate text-muted-foreground" title={d.label}>{d.label}</span>
          <span className={cn("relative h-5", negative && "before:absolute before:inset-y-0 before:left-1/2 before:w-px before:bg-border")}>
            <svg className="absolute inset-0 size-full overflow-visible" preserveAspectRatio="none" aria-hidden>
              <rect
                x={`${negative ? (d.value < 0 ? 50 - (Math.abs(d.value) / max) * 50 : 50) : 0}%`}
                width={`${(Math.abs(d.value) / max) * (negative ? 50 : 100)}%`}
                height="100%"
                rx={4}
                className={cn(SERIES, hover !== undefined && hover !== i && "opacity-60")}
              />
            </svg>
          </span>
          <span className="w-12 text-right tabular-nums">{full.format(d.value)}</span>
        </li>
      ))}
    </ul>
  );
}
