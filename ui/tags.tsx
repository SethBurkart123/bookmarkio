import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import {
  BookmarkIcon,
  BookOpenIcon,
  BriefcaseIcon,
  BrushIcon,
  BugIcon,
  CheckIcon,
  ChevronLeftIcon,
  CodeIcon,
  CpuIcon,
  FilmIcon,
  FlameIcon,
  Gamepad2Icon,
  GlobeIcon,
  GraduationCapIcon,
  HeartIcon,
  LayoutIcon,
  LightbulbIcon,
  MessageCircleIcon,
  MusicIcon,
  PaletteIcon,
  PlusIcon,
  RocketIcon,
  SparklesIcon,
  StarIcon,
  TagIcon,
  WrenchIcon,
  XIcon,
  ZapIcon,
  type LucideIcon,
} from "lucide-react";
import { useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { TAG_COLORS, type Api, type Facets, type TagStyle } from "../src/contracts.ts";
import { Button } from "@/components/fluid/button";
import { Combobox, ComboboxList, ComboboxPopup } from "@/components/ui/combobox";
import { cn } from "@/lib/utils";

export type Tag = Facets["tags"][number];
// The icons a tag can wear, by their lucide names (what the server stores).
const ICONS: Record<string, LucideIcon> = {
  star: StarIcon,
  bookmark: BookmarkIcon,
  code: CodeIcon,
  palette: PaletteIcon,
  rocket: RocketIcon,
  bug: BugIcon,
  lightbulb: LightbulbIcon,
  "book-open": BookOpenIcon,
  wrench: WrenchIcon,
  sparkles: SparklesIcon,
  flame: FlameIcon,
  heart: HeartIcon,
  zap: ZapIcon,
  tag: TagIcon,
  film: FilmIcon,
  music: MusicIcon,
  "graduation-cap": GraduationCapIcon,
  briefcase: BriefcaseIcon,
  "gamepad-2": Gamepad2Icon,
  cpu: CpuIcon,
  brush: BrushIcon,
  layout: LayoutIcon,
  "message-circle": MessageCircleIcon,
  globe: GlobeIcon,
};

/** The app's one pill: 28 px tall, 13 px medium text, a 14 px dot or icon, then the label. */
export const PILL = "inline-flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-full border bg-background px-2.5 font-medium text-[13px] text-foreground";

/** A tag's identity: its icon in its colour, else a dot in its colour; neutral grey until one is picked. Pass a facets tag as is. */
export function TagMark({ color, icon }: TagStyle) {
  const Icon = icon && ICONS[icon];
  const tint = color && `var(--tag-${color})`;
  if (Icon) return <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" style={tint ? { color: tint } : undefined} />;
  return <span aria-hidden className="size-2 shrink-0 rounded-full bg-muted-foreground/48" style={tint ? { background: tint } : undefined} />;
}

/** A tag as a readable pill in its own colour (tinted fill, border and text of one hue), led by its icon. Neutral when uncoloured. */
export function TagPill({ name, style, onClick, children }: { name: string; style?: TagStyle; onClick?(): void; children?: ReactNode }) {
  const Icon = style?.icon && ICONS[style.icon];
  const Root = onClick ? "button" : "span";
  return (
    <Root
      {...(onClick && { type: "button" as const, onClick })}
      style={{ "--tag": style?.color ? `var(--tag-${style.color})` : "var(--color-neutral-500)" } as CSSProperties}
      className={cn(
        PILL,
        "border-[color-mix(in_oklab,var(--tag)_36%,transparent)] bg-[color-mix(in_oklab,var(--tag)_14%,transparent)]",
        "text-[color-mix(in_oklab,var(--tag)_62%,black)] dark:text-[color-mix(in_oklab,var(--tag)_50%,white)]",
        onClick && "hover:bg-[color-mix(in_oklab,var(--tag)_22%,transparent)]",
      )}
    >
      {Icon && <Icon aria-hidden className="-ms-0.5 size-3.5 shrink-0" />}
      <span className="truncate">{name}</span>
      {children}
    </Root>
  );
}

type Props = {
  value: string[];
  onChange(next: string[]): void;
  tags: Tag[];
  id?: string;
  /** Opens the list from this element instead of the "+", and leaves showing the value to the caller. */
  trigger?: ReactElement;
};

/**
 * A "+" that opens the list, then the value as removable pills (the "+" leads so the list never moves as pills change): toggle known tags, create new ones (Enter or comma), and
 * restyle a tag from its mark or with Tab. The style editor covers the list from the same top edge, so the rows stay put.
 */
export function TagPicker({ value, onChange, tags, id, trigger }: Props) {
  const [input, setInput] = useState("");
  const [editing, setEditing] = useState<string>();
  // Shown at once, before the refetched facets confirm them; a new tag's style waits here until it is created.
  const [styles, setStyles] = useState<Record<string, TagStyle>>({});
  // The popover hangs from the row of pills, whose start stays put while the trigger changes from "Add tag" to "+".
  const anchor = useRef<HTMLButtonElement & HTMLDivElement>(null);
  const typed = input.trim();
  const known = [...new Set([...tags.map((t) => t.name), ...value])];
  const existing = (name: string) => known.find((k) => k.toLowerCase() === name.toLowerCase()); // tags match without regard to case
  const fresh = typed && !existing(typed) ? typed : undefined;
  const items = fresh ? [...known, fresh] : known;
  // New tags take the colour fewest tags have, so none starts grey.
  const used = TAG_COLORS.slice(0, -1).map((c) => tags.filter((t) => t.color === c).length);
  const style = (name: string): TagStyle =>
    styles[name] ?? tags.find((t) => t.name === name) ?? (name === fresh ? { color: TAG_COLORS[used.indexOf(Math.min(...used))] } : {});

  // shortcut: api() only fills ":id"; use api("PUT /api/tags/:name") once it fills any ":param".
  const send = (method: "PUT" | "DELETE", name: string, body?: Api["PUT /api/tags/:name"]["in"]) =>
    fetch(`/api/tags/${encodeURIComponent(name)}`, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) }).then((res) => {
      if (!res.ok) throw new Error(`Couldn't change ${name}.`);
      dispatchEvent(new Event("bookmarkest:tags"));
    });
  const save = (name: string, next: TagStyle) => send("PUT", name, { color: next.color ?? null, icon: next.icon ?? null });
  const restyle = (name: string, next: TagStyle) => {
    setStyles((all) => ({ ...all, [name]: next }));
    if (name !== fresh) void save(name, next);
  };
  const field = useRef<HTMLInputElement>(null);
  const highlighted = useRef<string>(undefined);
  const back = () => {
    setEditing(undefined);
    field.current?.focus();
  };
  const remove = (name: string) => {
    back();
    if (value.includes(name)) onChange(value.filter((v) => v !== name));
    void send("DELETE", name);
  };
  const pick = (next: string[]) => {
    for (const name of next) if (!known.includes(name)) void save(name, style(name));
    setInput("");
    setEditing(undefined);
    onChange(next);
  };

  const picker = (
    <Combobox
      multiple
      autoHighlight
      items={items}
      value={value}
      onValueChange={pick}
      inputValue={input}
      onInputValueChange={setInput}
      onItemHighlighted={(t) => (highlighted.current = t)}
      onOpenChange={(open, details) => {
        // Escape in the style editor steps back to the list instead of closing.
        if (!open && editing !== undefined && details.reason === "escape-key") {
          details.cancel();
          back();
        } else if (!open) setEditing(undefined);
      }}
    >
      <ComboboxPrimitive.Trigger
        ref={trigger && anchor}
        id={id}
        render={
          trigger ??
          (value.length ? (
            <Button variant="ghost" size="icon-compact" className="rounded-full" aria-label="Add tag">
              <PlusIcon />
            </Button>
          ) : (
            <Button variant="ghost" size="compact" leadingIcon={PlusIcon} className="-ms-2 rounded-full">
              Add tag
            </Button>
          ))
        }
      />
      <ComboboxPopup anchor={anchor} className="w-72 min-w-0 rounded-xl border-0 bg-surface-3 shadow-surface-3 *:min-w-0 before:hidden">
        <div className="flex items-center gap-2 border-b border-border/60 px-3">
          <ComboboxPrimitive.Input
            ref={field}
            aria-label="Tags"
            placeholder="Add or change tags"
            className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            onKeyDown={(e) => {
              // Tab styles the highlighted tag; comma adds what was typed.
              if (e.key === "Tab" && highlighted.current !== undefined) setEditing(highlighted.current);
              else if (e.key === "," && typed) pick([...new Set([...value, existing(typed) ?? typed])]);
              else return;
              e.preventDefault();
            }}
          />
          <kbd className="rounded border px-1.5 text-muted-foreground text-xs">T</kbd>
        </div>
        {/* Both views share one grid cell, so the popover is as tall as the taller of the two whichever is showing. */}
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]">
          <div className={cn("col-start-1 row-start-1 min-h-0", editing && "invisible")}>
            <ComboboxList>
              {(t: string) => (
                <ComboboxPrimitive.Item
                  key={t}
                  value={t}
                  className="group flex h-8 items-center gap-2 rounded-lg ps-2 pe-2 text-[13px] outline-none data-highlighted:bg-hover"
                >
                  {t === fresh ? (
                    <PlusIcon className="size-4 shrink-0 text-muted-foreground" />
                  ) : (
                    <span className="grid size-4 shrink-0 place-items-center rounded-[5px] border-[1.5px] border-border group-data-selected:border-transparent group-data-selected:bg-active">
                      <CheckIcon className="invisible size-3 group-data-selected:visible" strokeWidth={3} />
                    </span>
                  )}
                  <button
                    type="button"
                    className="grid size-6 shrink-0 place-items-center rounded-md hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={`Colour and icon of ${t}`}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditing(t);
                    }}
                  >
                    <TagMark {...style(t)} />
                  </button>
                  <span className="min-w-0 flex-1 truncate" title={t}>{t === fresh ? `Create “${t}”` : t}</span>
                </ComboboxPrimitive.Item>
              )}
            </ComboboxList>
          </div>
          {editing !== undefined && (
            <Editor
              name={editing}
              style={style(editing)}
              posts={editing === fresh ? undefined : (tags.find((t) => t.name === editing)?.count ?? 0)}
              onStyle={(next) => restyle(editing, next)}
              onDelete={() => remove(editing)}
              onBack={back}
            />
          )}
          {/* Reserves the editor's height in the shared cell, so opening it never resizes the popover. */}
          <div aria-hidden className="invisible col-start-1 row-start-1">
            <Editor name="" style={{}} posts={0} onStyle={() => {}} onDelete={() => {}} onBack={() => {}} />
          </div>
        </div>
      </ComboboxPopup>
    </Combobox>
  );
  if (trigger) return picker;
  return (
    <div ref={anchor} className="flex min-w-0 flex-wrap items-center gap-1.5">
      {picker}
      {value.map((t) => (
        <TagPill key={t} name={t} style={style(t)}>
          <button
            type="button"
            className="-me-1.5 grid size-5 shrink-0 place-items-center rounded-full opacity-70 hover:bg-[color-mix(in_oklab,var(--tag)_24%,transparent)] hover:opacity-100"
            aria-label={`Remove tag ${t}`}
            onClick={() => onChange(value.filter((v) => v !== t))}
          >
            <XIcon className="size-3" />
          </button>
        </TagPill>
      ))}
    </div>
  );
}

type EditorProps = {
  name: string;
  style: TagStyle;
  /** How many posts wear the tag; unset for one not created yet, which cannot be deleted. */
  posts?: number;
  onStyle(next: TagStyle): void;
  onDelete(): void;
  onBack(): void;
};

/** Nine colours and the icon set for one tag. Picking applies at once; picking the current icon again removes it. */
function Editor({ name, style, posts, onStyle, onDelete, onBack }: EditorProps) {
  const [sure, setSure] = useState(false);
  return (
    <div
      className="col-start-1 row-start-1 flex min-h-0 flex-col gap-3 overflow-y-auto bg-surface-3 p-2"
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key !== "Escape") e.stopPropagation(); // j, k and t act here, not on the feed behind
        // Arrows walk the swatches (WebKit on macOS does not Tab to buttons) as rows of both grids, so Up and Down retrace each other.
        const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="group"]')].flatMap((group) => {
          const cols = getComputedStyle(group).gridTemplateColumns.split(" ").length;
          const all = [...group.querySelectorAll<HTMLElement>("[aria-pressed]")];
          return Array.from({ length: Math.ceil(all.length / cols) }, (_, r) => all.slice(r * cols, (r + 1) * cols));
        });
        const r = rows.findIndex((row) => row.includes(e.target as HTMLElement));
        const [dr, dc] = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[e.key] ?? [];
        if (r < 0 || dr === undefined) return;
        e.preventDefault();
        const row = rows[Math.min(Math.max(r + dr, 0), rows.length - 1)]!;
        row[Math.min(Math.max(rows[r]!.indexOf(e.target as HTMLElement) + dc!, 0), row.length - 1)]!.focus();
      }}
    >
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="icon-compact" className="rounded-full" aria-label="Back to tags" onClick={onBack}>
          <ChevronLeftIcon />
        </Button>
        <TagPill name={name} style={style} />
      </div>
      <div className="grid grid-cols-9 gap-1" role="group" aria-label="Colour">
        {TAG_COLORS.map((c, i) => (
          <Swatch key={c} label={c} on={style.color === c} autoFocus={style.color ? style.color === c : i === 0} onPick={() => onStyle({ ...style, color: c })}>
            <span className="size-4 rounded-full" style={{ background: `var(--tag-${c})` }} />
          </Swatch>
        ))}
      </div>
      <div className="grid grid-cols-8 gap-1" role="group" aria-label="Icon">
        {Object.entries(ICONS).map(([icon, Icon]) => (
          <Swatch key={icon} label={icon} on={style.icon === icon} onPick={() => onStyle({ ...style, icon: style.icon === icon ? undefined : icon })}>
            <Icon className="size-4" style={style.color && style.icon === icon ? { color: `var(--tag-${style.color})` } : undefined} />
          </Swatch>
        ))}
      </div>
      {posts !== undefined && (
        // On posts, the first press asks again by saying what it will do.
        <Button variant="ghost" size="compact" className="self-start text-muted-foreground hover:text-destructive-foreground" onClick={() => (posts && !sure ? setSure(true) : onDelete())}>
          {sure ? `Remove from ${posts} ${posts === 1 ? "post" : "posts"}` : "Delete tag"}
        </Button>
      )}
    </div>
  );
}

function Swatch({ label, on, onPick, autoFocus, children }: { label: string; on: boolean; onPick(): void; autoFocus?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      autoFocus={autoFocus}
      className={cn(
        "grid aspect-square place-items-center rounded-md text-muted-foreground outline-none hover:bg-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
        on && "bg-active text-foreground ring-1 ring-foreground/30",
      )}
      aria-label={label}
      aria-pressed={on}
      onClick={(e) => {
        e.stopPropagation();
        onPick();
      }}
    >
      {children}
    </button>
  );
}
