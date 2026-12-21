import { CalendarIcon, CheckSquareIcon, CircleDotIcon, HashIcon, LinkIcon, ListIcon, TagsIcon, TextIcon, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { DbPropertyType, Facets, TagColor } from "../../../src/contracts.ts";
import { valueOf, type DbColumn, type DbRow } from "../../../src/database.ts";
import type { Plugin } from "../../feed.tsx";
import { PlatformIcon } from "../../filters.tsx";
import { date } from "../../grid.tsx";
import { TagPill } from "../../tags.tsx";
import { Badge } from "@/components/fluid/badge";
import { Checkbox } from "@/components/fluid/checkbox";
import { cn } from "@/lib/utils";

export const TYPE_ICONS: Record<DbPropertyType, LucideIcon> = {
  text: TextIcon,
  number: HashIcon,
  select: CircleDotIcon,
  multi: ListIcon,
  date: CalendarIcon,
  checkbox: CheckSquareIcon,
  url: LinkIcon,
};
export const TYPE_NAMES: Record<DbPropertyType, string> = {
  text: "Text",
  number: "Number",
  select: "Select",
  multi: "Multi-select",
  date: "Date",
  checkbox: "Checkbox",
  url: "Link",
};
export const columnIcon = (c: DbColumn) => (c.id === "tags" ? TagsIcon : TYPE_ICONS[c.type]);

/** What the views need beside the rows: the platforms' names and icons, the tags' colours. */
export type Context = { plugins: Plugin[]; tags: Facets["tags"] };

const OPTION_COLORS: TagColor[] = ["blue", "green", "orange", "purple", "pink", "teal", "yellow", "red", "gray"];
/** A new option's colour: the next in turn, so neighbours differ. */
export const nextColor = (count: number) => OPTION_COLORS[count % OPTION_COLORS.length]!;

/** How an option reads: a platform's name, Bookmark or Page, a checkbox's state, a month, or the value itself; "" reads "No <property>". */
export function optionLabel(c: Pick<DbColumn, "id" | "name" | "type">, value: string, ctx: Context): string {
  if (!value) return `No ${c.name.toLowerCase()}`;
  if (c.id === "platform") return ctx.plugins.find((p) => p.id === value)?.name ?? value;
  if (c.id === "type") return value === "page" ? "Page" : "Bookmark";
  if (c.id === "status") return value === "archive" ? "Archived" : "Inbox";
  if (c.id === "media") return value[0]!.toUpperCase() + value.slice(1);
  if (c.type === "checkbox") return value === "true" ? "Checked" : "Unchecked";
  if (c.type === "date") return new Date(`${value}-01T00:00:00`).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  return value;
}

export function optionColor(c: DbColumn, value: string, ctx: Context): TagColor | undefined {
  if (c.id === "tags") return ctx.tags.find((t) => t.name === value)?.color;
  return c.options?.find((o) => o.value === value)?.color;
}

/** The choices a select-like column offers: its options, else the values the rows have. */
export function choices(c: DbColumn, rows: DbRow[], ctx: Context): { value: string; label: string; color?: TagColor }[] {
  const values = new Set((c.options ?? []).map((o) => o.value));
  if (c.id === "tags") for (const t of ctx.tags) values.add(t.name);
  if (c.type === "checkbox") ["true", "false"].forEach((v) => values.add(v));
  for (const r of rows) {
    const v = valueOf(r, c.id);
    for (const x of Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v]) values.add(String(x));
  }
  return [...values].map((value) => ({ value, label: optionLabel(c, value, ctx), color: optionColor(c, value, ctx) }));
}

/** An option as a badge in its colour; a platform as its icon and name. */
export function Option({ column, value, ctx, className }: { column: DbColumn; value: string; ctx: Context; className?: string }) {
  if (column.id === "platform") {
    const plugin = ctx.plugins.find((p) => p.id === value) ?? { id: value, name: value };
    return (
      <span className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
        <PlatformIcon plugin={plugin} className="size-3.5" />
        <span className="truncate">{plugin.name}</span>
      </span>
    );
  }
  if (column.id === "tags") return <TagPill name={value} style={ctx.tags.find((t) => t.name === value)} />;
  return (
    <Badge color={optionColor(column, value, ctx) ?? "gray"} className={cn("min-w-0 max-w-full", className)} title={optionLabel(column, value, ctx)}>
      <span className="truncate">{optionLabel(column, value, ctx)}</span>
    </Badge>
  );
}

/** A day as the app writes one; a value that is no date shows as typed. */
// A date property holds a calendar day ("2026-01-15"), shown as that day wherever the person is; a bookmark's dates are moments.
const day = (value: unknown) => {
  const plain = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
  if (plain) {
    // Set with setFullYear, since a year under 100 given to the constructor is read as 1900 and up.
    const d = new Date(2000, Number(plain[2]) - 1, Number(plain[3]), 12);
    d.setFullYear(Number(plain[1]));
    return date(d.toISOString());
  }
  return Number.isNaN(Date.parse(String(value))) ? String(value) : date(String(value));
};
const host = (url: string) => URL.parse(url)?.hostname.replace(/^www\./, "") ?? url;
const MULTI_SHOWN = 3;
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

/** A value as a cell, a card line or a tooltip shows it; nothing for an empty one. onToggle makes a checkbox clickable. */
export function Value({ column, value, ctx, onToggle }: { column: DbColumn; value: unknown; ctx: Context; onToggle?: (checked: boolean) => void }): ReactNode {
  if (column.type === "checkbox")
    return <Checkbox size="compact" checked={value === true} onCheckedChange={onToggle} disabled={!onToggle} aria-label={column.name} onClick={(e) => e.stopPropagation()} />;
  if (value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length)) return null;
  switch (column.type) {
    case "select":
      return <Option column={column} value={String(value)} ctx={ctx} />;
    case "multi": {
      // A few chips and a count for the rest: a row of twenty would shrink every chip to a dot. The first gives way to a long name.
      const list = [...new Set([value].flat().map((v) => String(v)))];
      return (
        <span className="flex min-w-0 items-center gap-1 overflow-hidden" title={list.map((v) => optionLabel(column, v, ctx)).join(", ")}>
          {list.slice(0, MULTI_SHOWN).map((v, i) => (
            <span key={v} className={cn("flex", i ? "min-w-0 max-w-40 shrink-0" : "min-w-12 shrink")}>
              <Option column={column} value={v} ctx={ctx} />
            </span>
          ))}
          {list.length > MULTI_SHOWN && <span className="shrink-0 text-muted-foreground text-xs tabular-nums">+{list.length - MULTI_SHOWN}</span>}
        </span>
      );
    }
    case "date":
      return <span className="truncate tabular-nums">{day(value)}</span>;
    case "number":
      return <span className="min-w-0 truncate tabular-nums">{typeof value === "number" ? number.format(value) : String(value)}</span>;
    case "url":
      return (
        <a href={String(value)} target="_blank" rel="noreferrer" className="truncate underline decoration-border underline-offset-4 hover:decoration-foreground/40" onClick={(e) => e.stopPropagation()}>
          {host(String(value))}
        </a>
      );
    default:
      return <span className="min-w-0 truncate">{String(value)}</span>;
  }
}

/** The value as plain text, for a tooltip or a chart label. */
export function valueText(column: DbColumn, value: unknown, ctx: Context): string {
  if (Array.isArray(value)) return value.map((v) => optionLabel(column, String(v), ctx)).join(", ");
  if (value === undefined || value === null || value === "") return "";
  if (column.type === "select" || column.type === "checkbox") return optionLabel(column, String(value), ctx);
  if (column.type === "date") return day(value);
  return String(value);
}

/** The value a group key stands for, as a badge or a label. */
export function GroupLabel({ column, value, ctx }: { column: DbColumn; value: string; ctx: Context }) {
  if (!value) return <span className="text-muted-foreground">{optionLabel(column, value, ctx)}</span>;
  if (column.type === "select" || column.type === "multi" || column.type === "checkbox" || column.id === "platform") return <Option column={column} value={value} ctx={ctx} />;
  return <span className="font-medium">{optionLabel(column, value, ctx)}</span>;
}
