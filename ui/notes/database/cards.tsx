import { ChevronRightIcon, PlusIcon } from "lucide-react";
import { useMemo, useState, type CSSProperties, type DragEvent } from "react";
import type { RenderedBookmark } from "../../../src/contracts.ts";
import { boardGroup, colorOf, groupRows, valueOf, type DbColumn, type DbGroup, type DbRow } from "../../../src/database.ts";
import { card } from "../../card.ts";
import { Tile } from "../../grid.tsx";
import type { ViewProps } from "./database.tsx";
import { groupStart, RowColors, RowTitle, rowName, TINTED } from "./table.tsx";
import { GroupLabel, Value } from "./values.tsx";
import { cn } from "@/lib/utils";

/** A card holds whatever a post or page brings: it never grows past its column, long words break, and what still doesn't fit is clipped. */
const CONTAIN = "min-w-0 overflow-hidden grid-cols-[minmax(0,1fr)] [overflow-wrap:anywhere]";
const INTERACTIVE = "a, button, details, video[controls], audio, input, label, [role=checkbox]";
const tint = (props: ViewProps, row: DbRow): CSSProperties | undefined => {
  const color = colorOf(row, props.view.colors);
  return color ? ({ "--row-tint": `var(--tag-${color})` } as CSSProperties) : undefined;
};

/** What a post's library tile already shows (its name, platform, author, date and tags), so a gallery card doesn't repeat it. */
const ON_TILE = new Set(["title", "type", "platform", "author", "posted", "saved", "tags", "media", "url"]);

/** The shown properties under a card's title: the empty ones, unticked boxes and what the card already shows left out. */
function Fields({ props, row, skip = [], line }: { props: ViewProps; row: DbRow; skip?: Iterable<string>; line?: boolean }) {
  const left = new Set(["title", ...skip]);
  // The platform's icon already leads a post's name.
  if (row.kind === "bookmark") left.add("platform");
  const filled = props.shown.flatMap((c) => {
    if (left.has(c.id)) return [];
    const v = valueOf(row, c.id);
    if (v === undefined || v === null || v === "" || v === false || (Array.isArray(v) && !v.length)) return [];
    return [{ c, v }];
  });
  if (!filled.length) return null;
  return (
    // On one line (a list's row), what doesn't fit is cut at the end; on a card, the values wrap.
    <div className={cn("flex min-w-0 items-center gap-x-2 gap-y-1 overflow-hidden text-muted-foreground text-xs", line ? "flex-nowrap" : "flex-wrap")}>
      {filled.map(({ c, v }) => (
        <span key={c.id} className={cn("flex min-w-0 items-center gap-1", line ? "max-w-48 shrink-0" : "max-w-full")} title={c.name}>
          {/* A bare number or day says nothing on a card: the database's own carry their name. */}
          {!c.builtin && (c.type === "number" || c.type === "date") && <span className="max-w-24 shrink-0 truncate whitespace-nowrap text-muted-foreground/72 [overflow-wrap:normal]">{c.name}</span>}
          <Value column={c} value={v} ctx={props.ctx} onToggle={c.type === "checkbox" && !c.builtin ? (x) => props.setValue(row, c, x) : undefined} />
          {c.type === "checkbox" && <span className="min-w-0 truncate">{c.name}</span>}
        </span>
      ))}
    </div>
  );
}

/** A board card's picture: the post's own, or the page's opening lines. */
function Preview({ row }: { row: DbRow }) {
  if (row.kind === "page") return row.page.excerpt ? <p className="line-clamp-3 whitespace-pre-line text-muted-foreground text-sm">{row.page.excerpt}</p> : null;
  const src = card(row.bookmark as RenderedBookmark).src;
  return src ? <img src={src} alt="" loading="lazy" className="aspect-video w-full rounded-md bg-muted object-cover" /> : null;
}

/** A row's name as a button, so a card opens from the keyboard too; the card around it opens on a click anywhere else. */
function Opener({ props, row, className }: { props: ViewProps; row: DbRow; className?: string }) {
  return (
    <button type="button" className="min-w-0 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => props.open(row)}>
      <RowTitle row={row} ctx={props.ctx} className={className} />
    </button>
  );
}

const open = (props: ViewProps, row: DbRow) => (e: { target: EventTarget }) => !(e.target as Element).closest(INTERACTIVE) && props.open(row);

/** A section of grouped cards (gallery, list): its value and count, folded or open. */
function Section({ props, group, column, children }: { props: ViewProps; group: DbGroup; column?: DbColumn; children: React.ReactNode }) {
  const collapsed = new Set(props.view.collapsed ?? []);
  if (!column) return <>{children}</>;
  const fold = () => props.changeView({ collapsed: collapsed.has(group.key) ? [...collapsed].filter((k) => k !== group.key) : [...collapsed, group.key] });
  return (
    <section className="mt-4 first:mt-1">
      <button type="button" className="mb-2 flex max-w-full min-w-0 items-center gap-1.5 rounded-md px-1 py-1 text-sm hover:bg-accent" onClick={fold} aria-expanded={!collapsed.has(group.key)}>
        <ChevronRightIcon className={cn("size-4 text-muted-foreground transition-transform", !collapsed.has(group.key) && "rotate-90")} />
        <GroupLabel column={column} value={group.key} ctx={props.ctx} />
        <span className="text-muted-foreground tabular-nums">{group.rows.length}</span>
      </button>
      {!collapsed.has(group.key) && children}
    </section>
  );
}

function useGroups(props: ViewProps, group = props.view.group) {
  const column = group ? props.columns.find((c) => c.id === group) : undefined;
  const groups = useMemo(() => groupRows(props.rows, column, props.view.hiddenGroups), [props.rows, column, props.view.hiddenGroups]);
  return { column, groups };
}

const Empty = ({ props }: { props: ViewProps }) =>
  !props.loading && !props.rows.length ? (
    <p className="py-8 text-center text-muted-foreground text-sm">{props.all.length ? "No rows match the filters." : "Nothing here yet. Add a page with New, or a source in the settings."}</p>
  ) : null;

const SIZES = { small: 200, medium: 260, large: 340 };

/** Each post as the library draws it, and each page as its name over its opening text; in sections when grouped. */
export function Gallery(props: ViewProps) {
  const { column, groups } = useGroups(props);
  const width = SIZES[props.view.size ?? "medium"];
  const preview = props.view.preview !== "none";
  const marks = useMemo(() => Object.fromEntries(props.ctx.tags.map((t) => [t.name, t])), [props.ctx.tags]);
  return (
    <div className={TINTED}>
      <RowColors {...props} />
      <Empty props={props} />
      {groups.map((g) => (
        <Section key={g.key} props={props} group={g} column={column}>
          <div className="grid items-start gap-2 py-1" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${width}px, 1fr))` }}>
            {g.rows.map((row) => (
              <div
                key={row.key}
                data-card
                data-row-id={row.key}
                style={tint(props, row)}
                className={cn("grid gap-1 rounded-xl bg-transparent pb-1", CONTAIN)}
                // The library's tile takes focus; Enter or Space on it opens the row.
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.target as Element).matches("article") && (e.preventDefault(), props.open(row))}
              >
                {preview && row.kind === "bookmark" ? (
                  <Tile
                    b={row.bookmark as RenderedBookmark}
                    position={0}
                    selected={false}
                    picked={false}
                    marks={marks}
                    platform={props.ctx.plugins.find((p) => p.id === row.bookmark.plugin)}
                    onClick={() => props.open(row)}
                    onTag={() => props.open(row)}
                  />
                ) : null}
                {preview && row.kind === "bookmark" ? (
                  // The tile is a focusable article; screen readers get a plain button that opens the row too.
                  <button type="button" className="sr-only" onClick={() => props.open(row)}>
                    Open {rowName(row)}
                  </button>
                ) : (
                  <article className={cn("grid cursor-pointer gap-1.5 rounded-xl p-2 hover:bg-sidebar-accent/50", CONTAIN)} onClick={open(props, row)}>
                    <Opener props={props} row={row} className="[&>span:last-child]:line-clamp-2 [&>span:last-child]:whitespace-normal" />
                    {preview && row.kind === "page" && row.page.excerpt && <p className="line-clamp-8 whitespace-pre-line text-muted-foreground text-sm">{row.page.excerpt}</p>}
                  </article>
                )}
                <div className="min-w-0 px-2">
                  <Fields props={props} row={row} skip={row.kind === "bookmark" && preview ? ON_TILE : []} />
                </div>
              </div>
            ))}
            {column && (
              <button
                type="button"
                className="flex min-h-16 items-center justify-center gap-2 rounded-xl text-muted-foreground text-sm hover:bg-accent hover:text-foreground"
                onClick={() => props.newPage(groupStart(column, g.key))}
              >
                <PlusIcon className="size-4" /> New page
              </button>
            )}
          </div>
        </Section>
      ))}
    </div>
  );
}

/** One line per row: its name, then its shown properties. */
export function List(props: ViewProps) {
  const { column, groups } = useGroups(props);
  return (
    <div className={TINTED}>
      <RowColors {...props} />
      <Empty props={props} />
      {groups.map((g) => (
        <Section key={g.key} props={props} group={g} column={column}>
          <div className="grid">
            {g.rows.map((row) => (
              <div
                key={row.key}
                data-card
                data-row-id={row.key}
                style={tint(props, row)}
                className="flex min-h-9 min-w-0 cursor-pointer items-center gap-4 overflow-hidden rounded-md bg-transparent px-2 py-1 hover:bg-accent"
                onClick={open(props, row)}
              >
                <span className="flex min-w-0 flex-1">
                  <Opener props={props} row={row} />
                </span>
                <div className="flex min-w-0 max-w-[60%] shrink justify-end overflow-hidden">
                  <Fields props={props} row={row} line />
                </div>
              </div>
            ))}
          </div>
        </Section>
      ))}
    </div>
  );
}

/** Whether a card can be dragged to another column: the database's own select, multi and checkbox, and a bookmark's tags. */
const movable = (c: DbColumn) => (!c.builtin && (c.type === "select" || c.type === "multi" || c.type === "checkbox")) || c.id === "tags";

/** A column per value of the group property; dragging a card to another column gives it that value. */
export function Board(props: ViewProps) {
  const { column, groups } = useGroups(props, boardGroup(props.db, props.view));
  const [dragging, setDragging] = useState<{ row: DbRow; from: string }>();
  const [over, setOver] = useState<string>();
  const preview = props.view.preview === "content";
  if (!column) return null;
  const drop = (to: string) => {
    setOver(undefined);
    if (!dragging || dragging.from === to || !movable(column)) return;
    const { row, from } = dragging;
    const now = valueOf(row, column.id);
    const value =
      column.type === "multi"
        ? [...new Set([...(Array.isArray(now) ? now : now == null || now === "" ? [] : [String(now)]).filter((v) => v !== from), ...(to ? [to] : [])])]
        : column.type === "checkbox"
          ? to === "true"
          : to || null;
    if (column.id === "tags" && row.kind === "page") return;
    props.setValue(row, column, value);
  };
  const target = (key: string) => ({
    onDragOver: (e: DragEvent) => {
      if (!dragging || !movable(column)) return;
      e.preventDefault();
      setOver(key);
    },
    onDragLeave: () => setOver((o) => (o === key ? undefined : o)),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      drop(key);
    },
  });
  return (
    <div className={cn("flex min-w-0 gap-3 overflow-x-auto pb-3", TINTED)}>
      <RowColors {...props} />
      {groups.map((g) => (
        <div
          key={g.key}
          {...target(g.key)}
          data-over={over === g.key || undefined}
          className="flex w-64 min-w-0 shrink-0 flex-col gap-2 rounded-xl bg-muted/48 p-2 transition-colors data-over:bg-accent"
        >
          <div className="flex min-w-0 items-center gap-2 px-1 pt-0.5 text-sm">
            <GroupLabel column={column} value={g.key} ctx={props.ctx} />
            <span className="text-muted-foreground tabular-nums">{g.rows.length}</span>
          </div>
          {g.rows.map((row) => (
            <article
              key={row.key}
              data-card
              data-row-id={row.key}
              draggable={movable(column) && !(column.id === "tags" && row.kind === "page")}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = "move";
                setDragging({ row, from: g.key });
              }}
              onDragEnd={() => (setDragging(undefined), setOver(undefined))}
              style={tint(props, row)}
              className={cn("grid cursor-pointer gap-1.5 rounded-lg border bg-card p-2.5 shadow-xs transition-colors hover:border-foreground/20", CONTAIN)}
              onClick={open(props, row)}
            >
              {preview && <Preview row={row} />}
              <Opener props={props} row={row} className="[&>span:last-child]:whitespace-normal [&>span:last-child]:line-clamp-3" />
              <Fields props={props} row={row} skip={[column.id]} />
            </article>
          ))}
          <button
            type="button"
            className="flex h-8 items-center gap-2 rounded-md px-2 text-muted-foreground text-sm hover:bg-background/60 hover:text-foreground"
            onClick={() => props.newPage(groupStart(column, g.key))}
          >
            <PlusIcon className="size-4" /> New page
          </button>
        </div>
      ))}
    </div>
  );
}
