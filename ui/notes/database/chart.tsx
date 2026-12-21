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

/** Round steps for the axis: 0 up past the largest value, about four of them. */
function ticks(max: number) {
  if (max <= 0) return [0, 1];
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const out: number[] = [];
  for (let v = 0; v < max + step * 0.999; v += step) out.push(Math.round(v * 1e6) / 1e6);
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
  const measure = y ? `${{ sum: "Total", avg: "Average", min: "Least", max: "Most" }[spec.y!.agg]} ${y.name.toLowerCase()}` : "Rows";

  return (
    <div ref={box} className="grid gap-2 py-2">
      <p className="text-muted-foreground text-xs">
        {measure} by {x.name.toLowerCase()}
      </p>
      {!data.some((d) => d.value) ? (
        <p className="py-10 text-center text-muted-foreground text-sm">Nothing to chart yet.</p>
      ) : spec.type === "donut" ? (
        <Donut data={data} hover={hover} setHover={setHover} />
      ) : (
        <Axes data={data} width={width} line={spec.type === "line"} hover={hover} setHover={setHover} x={x} />
      )}
      <Table data={data} measure={measure} x={x} />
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

function Axes({ data, width, line, hover, setHover, x }: { data: Point[]; width: number; line: boolean; hover?: number; setHover(i?: number): void; x: DbColumn }) {
  const max = Math.max(...data.map((d) => d.value));
  const steps = ticks(max);
  const top = steps.at(-1)!;
  const w = Math.max(width, 200);
  const plotW = w - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const band = plotW / data.length;
  const barW = Math.min(24, band * 0.6);
  const cx = (i: number) => PAD.left + band * i + band / 2;
  const cy = (v: number) => PAD.top + plotH - (v / top) * plotH;
  // Labels along x: every one when they fit, else every nth.
  const every = Math.max(1, Math.ceil(data.length / Math.max(1, Math.floor(plotW / 72))));
  const path = data.map((d, i) => `${i ? "L" : "M"}${cx(i)},${cy(d.value)}`).join(" ");
  return (
    <div className="relative" onPointerLeave={() => setHover(undefined)}>
      <svg width={w} height={HEIGHT} role="img" aria-label={`Chart of ${data.length} ${x.name.toLowerCase()} values`} className="block overflow-visible">
        {steps.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={w - PAD.right} y1={cy(t)} y2={cy(t)} className="stroke-border" strokeWidth={1} />
            <text x={PAD.left - 8} y={cy(t)} dy="0.32em" textAnchor="end" className="fill-muted-foreground text-[11px] tabular-nums">
              {t >= 10000 ? compact.format(t) : full.format(t)}
            </text>
          </g>
        ))}
        {data.map((d, i) =>
          i % every ? null : (
            <text key={d.key} x={cx(i)} y={HEIGHT - PAD.bottom + 16} textAnchor="middle" className="fill-muted-foreground text-[11px]">
              {d.label.length > 14 ? `${d.label.slice(0, 13)}…` : d.label}
            </text>
          ),
        )}
        {line ? (
          <>
            <path d={path} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className={LINE} />
            {data.map((d, i) => (
              <circle key={d.key} cx={cx(i)} cy={cy(d.value)} r={hover === i ? 5 : 4} strokeWidth={2} className={cn(SERIES, "stroke-background")} />
            ))}
          </>
        ) : (
          data.map((d, i) => {
            const h = Math.max(0, cy(0) - cy(d.value));
            const r = Math.min(4, h, barW / 2);
            const x0 = cx(i) - barW / 2;
            const y0 = cy(d.value);
            // Rounded at the data end, square at the baseline.
            const bar = `M${x0},${y0 + h} V${y0 + r} Q${x0},${y0} ${x0 + r},${y0} H${x0 + barW - r} Q${x0 + barW},${y0} ${x0 + barW},${y0 + r} V${y0 + h} Z`;
            return <path key={d.key} d={bar} className={cn(SERIES, hover !== undefined && hover !== i && "opacity-60")} />;
          })
        )}
        {!line && data.length <= 16 &&
          data.map((d, i) => (
            <text key={d.key} x={cx(i)} y={cy(d.value) - 6} textAnchor="middle" className="fill-foreground text-[11px] tabular-nums">
              {d.value >= 10000 ? compact.format(d.value) : full.format(d.value)}
            </text>
          ))}
        {/* Hit areas wider than the marks. */}
        {data.map((d, i) => (
          <rect key={d.key} x={PAD.left + band * i} y={PAD.top} width={band} height={plotH} fill="transparent" onPointerEnter={() => setHover(i)} />
        ))}
      </svg>
      {hover !== undefined && data[hover] && <Tip point={data[hover]} at={{ left: cx(hover), top: cy(data[hover].value) - 8 }} />}
    </div>
  );
}

function Donut({ data, hover, setHover }: { data: Point[]; hover?: number; setHover(i?: number): void }) {
  // Eight slots; the rest fold into Other.
  const sorted = data.filter((d) => d.value > 0).toSorted((a, b) => b.value - a.value);
  const slices = sorted.length > 8 ? [...sorted.slice(0, 7), { key: "\0other", label: "Other", value: sorted.slice(7).reduce((s, d) => s + d.value, 0) }] : sorted;
  const total = slices.reduce((s, d) => s + d.value, 0);
  const R = 110;
  const r = 70;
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
      return `M${p(0, R)} A${R},${R} 0 1 1 ${p(Math.PI, R)} A${R},${R} 0 1 1 ${p(0, R)} M${p(0, r)} A${r},${r} 0 1 0 ${p(Math.PI, r)} A${r},${r} 0 1 0 ${p(0, r)} Z`;
    return `M${p(s, R)} A${R},${R} 0 ${large} 1 ${p(e, R)} L${p(e, r)} A${r},${r} 0 ${large} 0 ${p(s, r)} Z`;
  });
  const shown = hover !== undefined ? slices[hover] : undefined;
  return (
    <div className="flex flex-wrap items-center gap-6" onPointerLeave={() => setHover(undefined)}>
      <svg width={size} height={size} role="img" aria-label={`Donut chart of ${slices.length} values`} className="shrink-0">
        {arcs.map((d, i) => (
          <path key={slices[i]!.key} d={d} fillRule="evenodd" className={cn(SLOTS[i], hover !== undefined && hover !== i && "opacity-60")} onPointerEnter={() => setHover(i)} />
        ))}
        <text x={size / 2} y={size / 2} textAnchor="middle" dy="-0.2em" className="fill-foreground font-semibold text-xl tabular-nums">
          {full.format(shown?.value ?? total)}
        </text>
        <text x={size / 2} y={size / 2} textAnchor="middle" dy="1.3em" className="fill-muted-foreground text-xs">
          {shown ? (shown.label.length > 16 ? `${shown.label.slice(0, 15)}…` : shown.label) : "Total"}
        </text>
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

/** The numbers behind the chart, for reading exactly or without colour. */
function Table({ data, measure, x }: { data: Point[]; measure: string; x: DbColumn }) {
  return (
    <details className="text-sm">
      <summary className="w-fit cursor-pointer text-muted-foreground text-xs hover:text-foreground">Show as table</summary>
      <table className="mt-2 w-full max-w-md text-left">
        <thead className="text-muted-foreground text-xs">
          <tr>
            <th className="py-1 font-medium">{x.name}</th>
            <th className="py-1 text-right font-medium">{measure}</th>
          </tr>
        </thead>
        <tbody>
          {data.map((d) => (
            <tr key={d.key} className="border-t">
              <td className="py-1">{d.label}</td>
              <td className="py-1 text-right tabular-nums">{full.format(d.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
