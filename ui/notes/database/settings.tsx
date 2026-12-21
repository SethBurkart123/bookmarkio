import {
  CalendarRangeIcon,
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  CopyIcon,
  DatabaseIcon,
  EyeIcon,
  EyeOffIcon,
  GroupIcon,
  LibraryIcon,
  PaintBucketIcon,
  PlusIcon,
  SquareStackIcon,
  ChartColumnIcon,
  Trash2Icon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { ColumnFiltersState } from "@tanstack/react-table";
import { TAG_COLORS, type Database as Db, type DbColorRule, type DbFilterValue, type DbProperty, type DbPropertyType, type DbSource, type DbView, type Facets, type LibraryFilter, type TagColor } from "../../../src/contracts.ts";
import { boardGroup, retype, type DbColumn } from "../../../src/database.ts";
import { api } from "../../api.ts";
import { libraryFilterColumns, toChips, toFilters } from "../../filterbar.tsx";
import { pageTitle, usePages } from "../pages.ts";
import { LAYOUTS, type ViewProps } from "./database.tsx";
import { timelineSpec } from "./timeline.tsx";
import { choices, columnIcon, nextColor, optionLabel, TYPE_ICONS, TYPE_NAMES } from "./values.tsx";
import { Button } from "@/components/fluid/button";
import { DataTableFilterChips, DataTableFilters, useDataTable } from "@/components/fluid/data-table";
import { Input } from "@/components/fluid/input";
import { typeClass } from "@/lib/size-context";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/fluid/select";
import { Switch } from "@/components/fluid/switch";
import { cn } from "@/lib/utils";

type Pane = "main" | "properties" | "group" | "colors" | "chart" | "timeline" | "sources" | "edit";

const ROW = "flex h-7 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none";
const LABEL = cn("px-2 pt-3 pb-1 font-medium text-muted-foreground", typeClass("caption", "compact"));

function Row({ icon: Icon, label, value, onClick }: { icon: LucideIcon; label: string; value?: ReactNode; onClick(): void }) {
  return (
    <button type="button" className={ROW} onClick={onClick}>
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <span>{label}</span>
      <span className="ms-auto min-w-0 truncate text-muted-foreground">{value}</span>
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

function Head({ title, back }: { title: string; back(): void }) {
  return (
    <div className="mb-1 flex items-center gap-1">
      <Button variant="ghost" size="icon-xs" aria-label="Back" onClick={back}>
        <ArrowLeftIcon />
      </Button>
      <span className="font-medium">{title}</span>
    </div>
  );
}

// The select reads "" as nothing chosen, so every option's value goes in with a mark in front: "" (None, Same day) is then "=",
// and no option's own name can stand for another's.
const encode = (v: string) => "=" + v;
const decode = (v: string) => v.slice(1);
// A button's own label size is the app's larger one; in a panel it takes the panel's compact body text, like the controls beside it.
export const BUTTON = "text-[length:var(--fs-body-compact,12px)] leading-[var(--lh-body-compact,18px)] sm:text-[length:var(--fs-body-compact,12px)]";

/** A compact pick from a short list. */
export function Pick<T extends string>({ value, options, onChange, label, className }: { value: T; options: { value: T; label: string; icon?: LucideIcon }[]; onChange(v: T): void; label: string; className?: string }) {
  // The trigger sits in a column of its own, so its width and place in the row go on a box around it; the trigger fills
  // that box at the control's own height.
  return (
    <div className={cn("min-w-0", className)}>
      <Select size="compact" value={encode(value)} onValueChange={(v) => v != null && onChange(decode(v) as T)}>
        <SelectTrigger aria-label={label} className="w-full min-w-0" />
        <SelectContent>
          {options.map((o, i) => (
            <SelectItem key={encode(o.value)} value={encode(o.value)} index={i} icon={o.icon}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

const colorSwatch = (c: TagColor) => <span aria-hidden className="size-3 shrink-0 rounded-full" style={{ background: `var(--tag-${c})` }} />;

/** The view's settings, then the database's (sources, properties), Notion's panel in one popover. */
export function Settings(props: ViewProps & { onDeleted(): void; onDuplicated(id: string): void }) {
  const { view, db, changeView, change, columns } = props;
  const [pane, setPane] = useState<Pane>("main");
  const [name, setName] = useState(view.name);
  useEffect(() => setName(view.name), [view.id, view.name]);
  const back = () => setPane("main");
  const groupBy = view.layout === "board" ? boardGroup(db, view) : view.group;
  const groupName = columns.find((c) => c.id === groupBy)?.name;

  if (pane === "properties") return <Properties {...props} back={back} />;
  if (pane === "group") return <Group {...props} back={back} />;
  if (pane === "colors") return <Colors {...props} back={back} />;
  if (pane === "chart") return <ChartSettings {...props} back={back} />;
  if (pane === "timeline") return <TimelineSettings {...props} back={back} />;
  if (pane === "sources") return <Sources {...props} back={back} />;
  if (pane === "edit") return <EditProperties {...props} back={back} />;
  const others = db.views.length > 1;
  const previews = view.layout === "gallery" ? view.preview !== "none" : view.preview === "content";
  return (
    <div className="grid gap-0.5">
      <p className={cn(LABEL, "pt-1")}>View</p>
      <Input
        size="compact"
        value={name}
        maxLength={200}
        aria-label="View name"
        onChange={(e) => setName(e.target.value)}
        onBlur={() => name.trim() && name !== view.name && changeView({ name: name.trim() })}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      />
      <div className="mt-1 grid grid-cols-3 gap-1">
        {LAYOUTS.map((l) => (
          <button
            key={l.id}
            type="button"
            aria-pressed={view.layout === l.id}
            className="grid place-items-center gap-1 rounded-md border px-1 py-1.5 text-muted-foreground hover:bg-accent aria-pressed:border-brand aria-pressed:text-foreground"
            onClick={() => changeView({ layout: l.id, ...(l.id === "chart" && !view.chart ? { chart: { type: "bar", x: columns.find((c) => c.type === "select" || c.type === "multi")?.id ?? "platform" } } : {}) })}
          >
            <l.icon className="size-4" />
            {l.label}
          </button>
        ))}
      </div>
      <div className="mt-1" />
      {view.layout !== "chart" && view.layout !== "timeline" && <Row icon={EyeIcon} label="Properties" value={`${props.shown.length} shown`} onClick={() => setPane("properties")} />}
      {view.layout === "chart" && <Row icon={ChartColumnIcon} label="Chart" value={CHART_TYPES.find((t) => t.value === (view.chart?.type ?? "bar"))!.label} onClick={() => setPane("chart")} />}
      {view.layout === "timeline" && (
        <Row icon={CalendarRangeIcon} label="Dates" value={(() => { const t = timelineSpec(view, columns); return t.end ? `${t.start.name} to ${t.end.name}` : t.start.name; })()} onClick={() => setPane("timeline")} />
      )}
      {view.layout !== "chart" && view.layout !== "timeline" && <Row icon={GroupIcon} label="Group" value={groupName ?? "None"} onClick={() => setPane("group")} />}
      {view.layout !== "chart" && <Row icon={PaintBucketIcon} label="Conditional colour" value={view.colors?.length || undefined} onClick={() => setPane("colors")} />}
      {(view.layout === "gallery" || view.layout === "board") && (
        <Switch
          size="compact"
          className="px-2"
          label={
            <span className="flex items-center gap-2">
              <SquareStackIcon className="size-4 shrink-0 text-muted-foreground" />
              Show previews
            </span>
          }
          checked={previews}
          onToggle={() => changeView({ preview: previews ? "none" : "content" })}
        />
      )}
      {view.layout === "gallery" && (
        <div className={ROW}>
          <span className="ms-6">Card size</span>
          <Pick
            className="ms-auto w-28"
            label="Card size"
            value={view.size ?? "medium"}
            options={[{ value: "small", label: "Small" }, { value: "medium", label: "Medium" }, { value: "large", label: "Large" }]}
            onChange={(size) => changeView({ size })}
          />
        </div>
      )}
      <button
        type="button"
        className={ROW}
        onClick={() => {
          const copy: DbView = { ...structuredClone(view), id: crypto.randomUUID(), name: `${view.name} copy` };
          change((d) => ({ ...d, views: d.views.toSpliced(d.views.findIndex((v) => v.id === view.id) + 1, 0, copy) }));
          props.onDuplicated(copy.id);
        }}
      >
        <CopyIcon className="size-4 text-muted-foreground" /> Duplicate view
      </button>
      {others && (
        <button
          type="button"
          className={cn(ROW, "text-destructive-foreground")}
          onClick={() => {
            change((d) => ({ ...d, views: d.views.filter((v) => v.id !== view.id) }));
            props.onDeleted();
          }}
        >
          <Trash2Icon className="size-4" /> Delete view
        </button>
      )}
      <p className={LABEL}>Data</p>
      <Row icon={LibraryIcon} label="Sources" value={db.sources.length ? `${db.sources.length} · ${db.items.length} added` : db.items.length ? `${db.items.length} added` : "None"} onClick={() => setPane("sources")} />
      <Row icon={DatabaseIcon} label="Edit properties" value={db.properties.length || undefined} onClick={() => setPane("edit")} />
    </div>
  );
}

/** Which properties the view shows, and in what order. */
function Properties({ view, columns, shown, changeView, back }: ViewProps & { back(): void }) {
  const ids = shown.map((c) => c.id);
  const order = [...shown, ...columns.filter((c) => !ids.includes(c.id))];
  const set = (id: string, on: boolean) => {
    const hidden = columns.filter((c) => c.id !== "title" && (c.id === id ? !on : !ids.includes(c.id))).map((c) => c.id);
    changeView({ hidden, order: order.map((c) => c.id) });
  };
  const move = (i: number, by: number) => {
    const next = order.map((c) => c.id);
    const [id] = next.splice(i, 1);
    next.splice(i + by, 0, id!);
    changeView({ order: next, hidden: columns.filter((c) => c.id !== "title" && !ids.includes(c.id)).map((c) => c.id) });
  };
  return (
    <div className="grid gap-0.5">
      <Head title="Properties" back={back} />
      {order.map((c, i) => {
        const Icon = columnIcon(c);
        const on = ids.includes(c.id);
        return (
          <div key={c.id} className="group/p flex h-8 items-center gap-2 rounded-md px-2 hover:bg-accent">
            <Icon className="size-4 shrink-0 text-muted-foreground" />
            <span className={cn("min-w-0 flex-1 truncate", !on && "text-muted-foreground")}>{c.name}</span>
            {on && i > 0 && c.id !== "title" && (
              <Button variant="ghost" size="icon-xs" aria-label={`Move ${c.name} up`} className="opacity-0 group-hover/p:opacity-100 focus-visible:opacity-100" onClick={() => move(i, -1)}>
                <ArrowUpIcon />
              </Button>
            )}
            {on && i < shown.length - 1 && c.id !== "title" && (
              <Button variant="ghost" size="icon-xs" aria-label={`Move ${c.name} down`} className="opacity-0 group-hover/p:opacity-100 focus-visible:opacity-100" onClick={() => move(i, 1)}>
                <ArrowDownIcon />
              </Button>
            )}
            {c.id !== "title" && (
              <Button variant="ghost" size="icon-xs" aria-label={on ? `Hide ${c.name}` : `Show ${c.name}`} onClick={() => set(c.id, !on)}>
                {on ? <EyeIcon /> : <EyeOffIcon />}
              </Button>
            )}
          </div>
        );
      })}
      {view.layout === "table" && <p className="px-2 pt-2 text-muted-foreground">Drag a column's header to move it, or its edge to resize it.</p>}
    </div>
  );
}

const groupable = (c: DbColumn) => c.type !== "text" || c.id === "author";

/** What the view groups by, and which groups it leaves out. */
function Group(props: ViewProps & { back(): void }) {
  const { view, columns, db, changeView, back, all, ctx } = props;
  const board = view.layout === "board";
  const by = board ? boardGroup(db, view) : view.group;
  const column = columns.find((c) => c.id === by);
  const options = [
    ...(board ? [] : [{ value: "", label: "None" }]),
    ...columns.filter((c) => groupable(c) && (!board || c.type === "select" || c.type === "multi" || c.type === "checkbox" || c.id === "platform" || c.id === "author")).map((c) => ({ value: c.id, label: c.name, icon: columnIcon(c) })),
  ];
  const values = column ? [...choices(column, all, ctx).map((o) => o.value), ...(column.type === "checkbox" ? [] : [""])] : [];
  const hidden = new Set(view.hiddenGroups ?? []);
  return (
    <div className="grid gap-1">
      <Head title="Group" back={back} />
      <div className="flex items-center gap-2 px-2">
        <span className="text-muted-foreground">Group by</span>
        <Pick className="ms-auto w-40" label="Group by" value={by ?? ""} options={options} onChange={(group) => changeView({ group: group || undefined, hiddenGroups: [], collapsed: [] })} />
      </div>
      {column && (
        <>
          <p className={LABEL}>Groups</p>
          {[...new Set(column.type === "date" ? values.map((v) => v.slice(0, 7)) : values)].map((v) => (
            <Switch
              key={v}
              size="compact"
              className="px-2"
              label={optionLabel(column, v, ctx)}
              checked={!hidden.has(v)}
              onToggle={() => changeView({ hiddenGroups: hidden.has(v) ? [...hidden].filter((h) => h !== v) : [...hidden, v] })}
            />
          ))}
        </>
      )}
    </div>
  );
}

/** A colour rule's condition, in a word: is (an option), contains (text), at least/most (a number), on or after/before (a day). */
function Condition({ column, value, onChange, props }: { column: DbColumn; value: DbFilterValue; onChange(v: DbFilterValue): void; props: ViewProps }) {
  if (column.type === "select" || column.type === "multi" || column.type === "checkbox") {
    const opts = choices(column, props.all, props.ctx);
    const v = value.kind === "options" ? (value.values[0] ?? "") : "";
    return <Pick className="w-full" label="Value" value={v} options={[{ value: "", label: "Choose…" }, ...opts.map((o) => ({ value: o.value, label: o.label }))]} onChange={(x) => onChange({ kind: "options", values: x ? [x] : [] })} />;
  }
  if (column.type === "number")
    return (
      <div className="flex items-center gap-1">
        <Input size="compact" type="number" placeholder="At least" aria-label="At least" defaultValue={value.kind === "number" ? value.min : undefined} onBlur={(e) => onChange({ kind: "number", min: e.target.value === "" ? undefined : Number(e.target.value), max: value.kind === "number" ? value.max : undefined })} />
        <Input size="compact" type="number" placeholder="At most" aria-label="At most" defaultValue={value.kind === "number" ? value.max : undefined} onBlur={(e) => onChange({ kind: "number", min: value.kind === "number" ? value.min : undefined, max: e.target.value === "" ? undefined : Number(e.target.value) })} />
      </div>
    );
  if (column.type === "date")
    return (
      <div className="flex items-center gap-1">
        <Input size="compact" type="date" aria-label="From" defaultValue={value.kind === "date" ? value.from : undefined} onBlur={(e) => onChange({ kind: "date", op: "between", from: e.target.value || undefined, to: value.kind === "date" ? value.to : undefined })} />
        <Input size="compact" type="date" aria-label="To" defaultValue={value.kind === "date" ? value.to : undefined} onBlur={(e) => onChange({ kind: "date", op: "between", from: value.kind === "date" ? value.from : undefined, to: e.target.value || undefined })} />
      </div>
    );
  return <Input size="compact" placeholder="Contains…" aria-label="Contains" defaultValue={value.kind === "text" ? value.query : ""} onBlur={(e) => onChange({ kind: "text", op: "contains", query: e.target.value })} />;
}

const emptyCondition = (c: DbColumn): DbFilterValue =>
  c.type === "select" || c.type === "multi" || c.type === "checkbox" ? { kind: "options", values: [] } : c.type === "number" ? { kind: "number" } : c.type === "date" ? { kind: "date", op: "between" } : { kind: "text", query: "", op: "contains" };

/** Rows that match a rule take its colour; the first rule a row matches wins. */
function Colors(props: ViewProps & { back(): void }) {
  const { view, columns, changeView, back } = props;
  const rules = view.colors ?? [];
  // Each edit applies to the view's rules as they are when it is saved, by rule id, so another window's edit to another rule stays.
  const edit = (fn: (rules: DbColorRule[]) => DbColorRule[]) => changeView((v) => ({ colors: fn(v.colors ?? []) }));
  const at = (id: string, fn: (r: DbColorRule) => DbColorRule) => edit((all) => all.map((x) => (x.id === id ? fn(x) : x)));
  const first = columns.find((c) => c.type === "select") ?? columns.find((c) => c.id === "tags")!;
  return (
    <div className="grid gap-2">
      <Head title="Conditional colour" back={back} />
      {!rules.length && <p className="px-2 text-muted-foreground">Colour the rows that match a rule, to pick out a kind, a tag or what's overdue at a glance.</p>}
      {rules.map((r, i) => {
        const column = columns.find((c) => c.id === r.property) ?? first;
        return (
          <div key={r.id} className="grid gap-1.5 rounded-lg border p-2">
            <div className="flex items-center gap-1">
              <Pick
                className="flex-1"
                label="Property"
                value={column.id}
                options={columns.map((c) => ({ value: c.id, label: c.name, icon: columnIcon(c) }))}
                onChange={(id) => at(r.id, (x) => ({ ...x, property: id, value: emptyCondition(columns.find((c) => c.id === id)!) }))}
              />
              <Pick
                className="w-28"
                label="Colour"
                value={r.color}
                options={TAG_COLORS.map((c) => ({ value: c, label: c[0]!.toUpperCase() + c.slice(1) }))}
                onChange={(color) => at(r.id, (x) => ({ ...x, color }))}
              />
              <Button variant="ghost" size="icon-xs" aria-label="Remove rule" onClick={() => edit((all) => all.filter((x) => x.id !== r.id))}>
                <XIcon />
              </Button>
            </div>
            <Condition key={`${r.id}:${column.id}`} column={column} value={r.value} props={props} onChange={(value) => at(r.id, (x) => ({ ...x, value }))} />
            <span className="flex items-center gap-1.5 text-muted-foreground">{colorSwatch(r.color)} Rows matching this take its colour.</span>
          </div>
        );
      })}
      <Button variant="secondary" size="compact" className={BUTTON} leadingIcon={PlusIcon} onClick={() => {
        // The id is made once, so replaying this change (after a conflict) adds the same rule a later edit names.
        const id = crypto.randomUUID();
        edit((all) => [...all, { id, property: first.id, value: emptyCondition(first), color: nextColor(all.length) }]);
      }}>
        New colour rule
      </Button>
    </div>
  );
}

function TimelineSettings({ view, columns, changeView, back }: ViewProps & { back(): void }) {
  const spec = timelineSpec(view, columns);
  const dates = columns.filter((c) => c.type === "date").map((c) => ({ value: c.id, label: c.name, icon: columnIcon(c) }));
  const set = (patch: Partial<NonNullable<DbView["timeline"]>>) => changeView({ timeline: { start: spec.start.id, end: spec.end?.id, zoom: spec.zoom, table: spec.table, ...patch } });
  return (
    <div className="grid gap-2">
      <Head title="Dates" back={back} />
      <div className="grid grid-cols-[5rem_1fr] items-center gap-2 px-2">
        <span className="text-muted-foreground">Starts</span>
        <Pick label="Start date" value={spec.start.id} options={dates} onChange={(start) => set({ start })} />
        <span className="text-muted-foreground">Ends</span>
        <Pick label="End date" value={spec.end?.id ?? ""} options={[{ value: "", label: "Same day" }, ...dates.filter((d) => d.value !== spec.start.id)]} onChange={(end) => set({ end: end || undefined })} />
      </div>
    </div>
  );
}

function ChartSettings({ view, columns, changeView, back }: ViewProps & { back(): void }) {
  const spec = view.chart ?? { type: "bar" as const, x: "platform" };
  const numbers = columns.filter((c) => c.type === "number");
  const set = (patch: Partial<NonNullable<DbView["chart"]>>) => changeView({ chart: { ...spec, ...patch } });
  return (
    <div className="grid gap-2">
      <Head title="Chart" back={back} />
      <div className="grid grid-cols-[5rem_1fr] items-center gap-2 px-2">
        <span className="text-muted-foreground">Type</span>
        <Pick label="Chart type" value={spec.type} options={CHART_TYPES} onChange={(type) => set({ type })} />
        <span className="text-muted-foreground">Across</span>
        <Pick label="Across" value={spec.x} options={columns.filter(groupable).map((c) => ({ value: c.id, label: c.name, icon: columnIcon(c) }))} onChange={(x) => set({ x })} />
        <span className="text-muted-foreground">Measure</span>
        <Pick
          label="Measure"
          value={spec.y ? `${spec.y.agg}:${spec.y.property}` : "count"}
          options={[
            { value: "count", label: "Count of rows" },
            ...numbers.flatMap((c) => (["sum", "avg", "min", "max"] as const).map((agg) => ({ value: `${agg}:${c.id}`, label: `${{ sum: "Total", avg: "Average", min: "Least", max: "Most" }[agg]} ${c.name}` }))),
          ]}
          onChange={(v) => set({ y: v === "count" ? undefined : { agg: v.split(":")[0] as "sum", property: v.slice(v.indexOf(":") + 1) } })}
        />
      </div>
    </div>
  );
}

/** The sort: properties in order, each up or down; the first decides, the next break its ties. */
export function SortPanel({ view, columns, changeView }: ViewProps) {
  const sort = view.sort ?? [];
  // Each edit applies to the view's sort as it is when saved, by the property it sorts on.
  type Sort = NonNullable<DbView["sort"]>;
  const edit = (fn: (sort: Sort) => Sort) => changeView((v) => ({ sort: fn(v.sort ?? []) }));
  const free = columns.filter((c) => !sort.some((s) => s.id === c.id));
  return (
    <div className="grid gap-1.5">
      <p className={cn(LABEL, "pt-1")}>Sort</p>
      {!sort.length && <p className="px-2 text-muted-foreground">Rows are in the order they came in: sources first, then bookmarks added by hand, then pages.</p>}
      {sort.map((s, i) => (
        <div key={s.id} className="flex items-center gap-1">
          <Pick className="flex-1" label="Sort by" value={s.id} options={[columns.find((c) => c.id === s.id)!, ...free].filter(Boolean).map((c) => ({ value: c.id, label: c.name, icon: columnIcon(c) }))} onChange={(id) => edit((all) => all.map((x) => (x.id === s.id ? { ...x, id } : x)))} />
          <Pick className="w-32" label="Direction" value={s.desc ? "desc" : "asc"} options={[{ value: "asc", label: "Ascending" }, { value: "desc", label: "Descending" }]} onChange={(d) => edit((all) => all.map((x) => (x.id === s.id ? { ...x, desc: d === "desc" } : x)))} />
          <Button variant="ghost" size="icon-xs" aria-label="Remove sort" onClick={() => edit((all) => all.filter((x) => x.id !== s.id))}>
            <XIcon />
          </Button>
        </div>
      ))}
      {free.length > 0 && (
        <Button variant="secondary" size="compact" className={BUTTON} leadingIcon={PlusIcon} onClick={() => edit((all) => [...all, { id: free[0]!.id, desc: free[0]!.type === "date" }])}>
          Add a sort
        </Button>
      )}
    </div>
  );
}

const CHART_TYPES: { value: NonNullable<DbView["chart"]>["type"]; label: string }[] = [
  { value: "bar", label: "Columns" },
  { value: "hbar", label: "Bars" },
  { value: "line", label: "Line" },
  { value: "area", label: "Area" },
  { value: "pie", label: "Pie" },
  { value: "donut", label: "Donut" },
];
const SOURCE_LIMITS = [100, 250, 500, 1000, 2000].map((n) => ({ value: String(n), label: `Newest ${n}` }));

/** A library filter as the separate conditions it holds, each as a filter of its own; a creator keeps its platform, and a
 * collection its platform, since each is read with it. */
function conditions(f: LibraryFilter): LibraryFilter[] {
  const not = f.not ? { not: true } : {};
  const out: LibraryFilter[] = [];
  if (f.author) out.push({ author: f.author, ...(f.plugin && { plugin: f.plugin }), ...(f.collection && { collection: f.collection }), ...not });
  else if (f.plugin) out.push({ plugin: f.plugin, ...(f.collection && { collection: f.collection }), ...not });
  for (const k of ["tag", "media", "status", "authorHas", "posted", "saved"] as const) if (f[k]) out.push({ [k]: f[k], ...not });
  return out;
}
const keyOf = (f: LibraryFilter) => JSON.stringify(Object.entries(f).sort(([a], [b]) => a.localeCompare(b)));

/** One library source: the library's filter chips and a search, as the library itself takes them. */
function LibrarySource({ source, facets, onChange, onRemove }: { source: Extract<DbSource, { kind: "library" }>; facets?: Facets; onChange(s: DbSource): void; onRemove(): void }) {
  const columns = useMemo(() => libraryFilterColumns(facets), [facets]);
  // Chips being edited (one with no value yet has no filter), for as long as the source holds what they wrote.
  const [held, setHeld] = useState<{ at: string; chips: ColumnFiltersState }>();
  const current = JSON.stringify(source.filters);
  const chips = held?.at === current ? held.chips : toChips(source.filters);
  // What the chips can't show (a tag both kept and left out) stays as it is. Filters are compared one condition at a time, so a
  // filter holding two (a platform and a tag) whose conditions both have chips isn't kept again when one chip goes.
  const unshown = (old: typeof source.filters) => {
    const shown = new Set(toFilters(toChips(old), old).flatMap(conditions).map(keyOf));
    const kept = new Map(old.flatMap(conditions).map((c) => [keyOf(c), c]));
    return [...kept].filter(([k]) => !shown.has(k)).map(([, c]) => c);
  };
  const table = useDataTable<unknown>({
    data: NONE,
    columns,
    manualFiltering: true,
    state: { columnFilters: chips },
    onColumnFiltersChange: (next) => {
      const now = typeof next === "function" ? next(chips) : next;
      const filters = [...toFilters(now, source.filters), ...unshown(source.filters)];
      setHeld({ at: JSON.stringify(filters), chips: now });
      onChange({ ...source, filters });
    },
  });
  return (
    <div className="grid gap-1.5 rounded-lg border p-2">
      <div className="flex items-center gap-2">
        <LibraryIcon className="size-4 text-muted-foreground" />
        <span className="font-medium">Library</span>
        <Button variant="ghost" size="icon-xs" className="ms-auto" aria-label="Remove source" onClick={onRemove}>
          <XIcon />
        </Button>
      </div>
      <Input key={source.q ?? ""} size="compact" placeholder="Search (optional)" aria-label="Search" defaultValue={source.q} onBlur={(e) => e.target.value !== (source.q ?? "") && onChange({ ...source, q: e.target.value || undefined })} />
      <div className="flex flex-wrap items-center gap-1">
        <DataTableFilterChips table={table} size="compact" />
        {!chips.length && <DataTableFilters table={table} size="compact" add />}
      </div>
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground">{source.filters.length || source.q ? "Matching bookmarks" : "Every bookmark"}</span>
        <Pick className="ms-auto w-36" label="How many" value={String(source.limit ?? 500)} options={SOURCE_LIMITS} onChange={(n) => onChange({ ...source, limit: Number(n) })} />
      </div>
    </div>
  );
}
const NONE: unknown[] = [];

/** Where the bookmarks come from: library filters, other databases, and the ones added by hand. */
function Sources({ id, db, change, back }: ViewProps & { back(): void }) {
  const [facets, setFacets] = useState<Facets>();
  useEffect(() => void api("GET /api/facets").then(setFacets, () => {}), []);
  const pages = usePages();
  const databases = (pages ?? []).filter((p) => p.kind === "database" && p.id !== id);
  // Each edit applies to the sources as they are when it is saved, so another window's edit to another source stays.
  const set = (fn: (sources: DbSource[]) => DbSource[]) => change((d) => ({ ...d, sources: fn(d.sources) }));
  const at = (s: DbSource) => set((all) => all.map((x) => (x.id === s.id ? s : x)));
  const drop = (id: string) => set((all) => all.filter((x) => x.id !== id));
  return (
    <div className="grid gap-2">
      <Head title="Sources" back={back} />
      <p className="px-2 text-muted-foreground">Bookmarks matching a source join the database on their own, and leave it when they stop matching.</p>
      {db.sources.map((s) =>
        s.kind === "library" ? (
          <LibrarySource key={s.id} source={s} facets={facets} onChange={at} onRemove={() => drop(s.id)} />
        ) : (
          <DatabaseSource key={s.id} source={s} databases={databases} onChange={at} onRemove={() => drop(s.id)} />
        ),
      )}
      <div className="grid grid-cols-2 gap-1">
        <Button variant="secondary" size="compact" className={BUTTON} leadingIcon={LibraryIcon} onClick={() => {
          const id = crypto.randomUUID();
          set((all) => [...all, { id, kind: "library", filters: [] }]);
        }}>
          Library
        </Button>
        <Button
          variant="secondary"
          size="compact"
          className={BUTTON}
          leadingIcon={DatabaseIcon}
          disabled={!databases.length}
          onClick={() => {
            const id = crypto.randomUUID();
            set((all) => [...all, { id, kind: "database", database: databases[0]!.id }]);
          }}
        >
          Database
        </Button>
      </div>
      <p className="px-2 text-muted-foreground">
        {db.items.length ? `${db.items.length} added by hand. ` : ""}
        {db.removed?.length ? `${db.removed.length} taken out of the sources. ` : ""}
        Add one bookmark from New's menu.
      </p>
      {!!db.removed?.length && (
        <Button variant="ghost" size="compact" className={BUTTON} onClick={() => change((d) => ({ ...d, removed: [] }))}>
          Bring back the ones taken out
        </Button>
      )}
    </div>
  );
}

function DatabaseSource({ source, databases, onChange, onRemove }: { source: Extract<DbSource, { kind: "database" }>; databases: { id: string; title: string }[]; onChange(s: DbSource): void; onRemove(): void }) {
  const [views, setViews] = useState<DbView[]>([]);
  useEffect(() => {
    // Only the database picked now: an answer for one picked before it is dropped.
    let live = true;
    setViews([]);
    void api("GET /api/pages/:id", { id: source.database }).then(
      (p) => live && setViews(p.database?.views ?? []),
      () => live && setViews([]),
    );
    return () => void (live = false);
  }, [source.database]);
  return (
    <div className="grid gap-1.5 rounded-lg border p-2">
      <div className="flex items-center gap-2">
        <DatabaseIcon className="size-4 text-muted-foreground" />
        <span className="font-medium">Database</span>
        <Button variant="ghost" size="icon-xs" className="ms-auto" aria-label="Remove source" onClick={onRemove}>
          <XIcon />
        </Button>
      </div>
      <Pick label="Database" value={source.database} options={databases.map((d) => ({ value: d.id, label: pageTitle(d) }))} onChange={(database) => onChange({ ...source, database, view: undefined })} />
      {views.length > 0 && (
        <Pick label="As its view filters it" value={source.view ?? views[0]!.id} options={views.map((v) => ({ value: v.id, label: `As “${v.name}” filters it` }))} onChange={(view) => onChange({ ...source, view })} />
      )}
    </div>
  );
}

/** The database without a property: its values, and every view's filter, sort, group, colour rule and chart that used it. */
function withoutProperty(d: Db, id: string): Db {
  const values = Object.fromEntries(Object.entries(d.values).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).filter(([p]) => p !== id))]));
  return {
    ...d,
    properties: d.properties.filter((x) => x.id !== id),
    values,
    views: d.views.map((v) => ({
      ...v,
      filters: v.filters?.filter((f) => f.id !== id),
      sort: v.sort?.filter((s) => s.id !== id),
      group: v.group === id ? undefined : v.group,
      colors: v.colors?.filter((c) => c.property !== id),
      ...(v.chart && { chart: { ...v.chart, x: v.chart.x === id ? "type" : v.chart.x, y: v.chart.y?.property === id ? undefined : v.chart.y } }),
    })),
  };
}

const TYPES = (Object.keys(TYPE_NAMES) as DbPropertyType[]).map((t) => ({ value: t, label: TYPE_NAMES[t], icon: TYPE_ICONS[t] }));

/** The database's own properties: add, rename, retype, their options, delete. */
function EditProperties({ db, change, back }: ViewProps & { back(): void }) {
  const set = (fn: (p: DbProperty[]) => DbProperty[]) => change((d: Db) => ({ ...d, properties: fn(d.properties) }));
  // A patch, or (for its options) a function of the property as it is when saved, so another window's new option stays.
  const at = (id: string, edit: Partial<DbProperty> | ((p: DbProperty) => Partial<DbProperty>)) => {
    if (typeof edit === "function") return set((ps) => ps.map((p) => (p.id === id ? { ...p, ...edit(p) } : p)));
    const patch = edit;
    return patch.type && patch.type !== db.properties.find((p) => p.id === id)?.type
      ? // A new type carries each row's value over (or drops it), and the filters and colour rules written for the old one go.
        change((d: Db) => {
          const next = retype(d, id, patch.type!);
          const views = next.views.map((v) => ({ ...v, filters: v.filters?.filter((f) => f.id !== id), colors: v.colors?.filter((c) => c.property !== id) }));
          return { ...next, views };
        })
      : set((ps) => ps.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  };
  const [open, setOpen] = useState<string>();
  return (
    <div className="grid gap-1">
      <Head title="Edit properties" back={back} />
      {!db.properties.length && <p className="px-2 pb-1 text-muted-foreground">Add your own columns: a status, a rating, a due date. Name, Platform, Tags and the dates come with every row.</p>}
      {db.properties.map((p) => {
        const Icon = TYPE_ICONS[p.type];
        return (
          <div key={p.id} className="rounded-lg border">
            <button type="button" className={ROW} onClick={() => setOpen(open === p.id ? undefined : p.id)} aria-expanded={open === p.id}>
              <Icon className="size-4 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              <span className="text-muted-foreground">{TYPE_NAMES[p.type]}</span>
              <ChevronRightIcon className={cn("size-4 text-muted-foreground transition-transform", open === p.id && "rotate-90")} />
            </button>
            {open === p.id && <PropertyEditor property={p} onChange={(patch) => at(p.id, patch)} onDelete={() => change((d) => withoutProperty(d, p.id))} />}
          </div>
        );
      })}
      <Button
        variant="secondary"
        size="compact"
        className={BUTTON}
        leadingIcon={PlusIcon}
        onClick={() => {
          const id = crypto.randomUUID();
          set((ps) => [...ps, { id, name: `Property ${ps.length + 1}`, type: "select", options: [] }]);
          setOpen(id);
        }}
      >
        New property
      </Button>
    </div>
  );
}

function PropertyEditor({ property: p, onChange, onDelete }: { property: DbProperty; onChange(edit: Partial<DbProperty> | ((p: DbProperty) => Partial<DbProperty>)): void; onDelete(): void }) {
  const [name, setName] = useState(p.name);
  const [option, setOption] = useState("");
  const options = p.options ?? [];
  const addOption = () => {
    const v = option.trim();
    if (v && !options.some((o) => o.value === v))
      onChange((now) => ({ options: (now.options ?? []).some((o) => o.value === v) ? now.options : [...(now.options ?? []), { value: v, color: nextColor(now.options?.length ?? 0) }] }));
    setOption("");
  };
  return (
    <div className="grid gap-1.5 border-t p-2">
      <Input size="compact" maxLength={200} value={name} aria-label="Property name" onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && onChange({ name: name.trim() })} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
      <Pick label="Type" value={p.type} options={TYPES} onChange={(type) => onChange({ type, options: type === "select" || type === "multi" ? options : undefined })} />
      {(p.type === "select" || p.type === "multi") && (
        <div className="grid gap-1">
          {options.map((o, i) => (
            <div key={o.value} className="flex items-center gap-1">
              <Pick
                className="w-12 [&_[data-slot=select-value]]:hidden"
                label={`Colour of ${o.value}`}
                value={o.color ?? "gray"}
                options={TAG_COLORS.map((c) => ({ value: c, label: c[0]!.toUpperCase() + c.slice(1) }))}
                onChange={(color) => onChange((now) => ({ options: (now.options ?? []).map((x) => (x.value === o.value ? { ...x, color } : x)) }))}
              />
              <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate">
                {colorSwatch(o.color ?? "gray")}
                {o.value}
              </span>
              <Button variant="ghost" size="icon-xs" aria-label={`Remove ${o.value}`} onClick={() => onChange((now) => ({ options: (now.options ?? []).filter((x) => x.value !== o.value) }))}>
                <XIcon />
              </Button>
            </div>
          ))}
          <Input size="compact" maxLength={200} placeholder="Add an option…" aria-label="Add an option" value={option} onChange={(e) => setOption(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addOption()} onBlur={addOption} />
        </div>
      )}
      <Button variant="ghost" size="compact" leadingIcon={Trash2Icon} className={cn(BUTTON, "text-destructive-foreground")} onClick={onDelete}>
        Delete property
      </Button>
    </div>
  );
}

