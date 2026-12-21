import { XIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { rowKey, type DbProperty } from "../../../src/contracts.ts";
import { pageTitle } from "../pages.ts";
import { Pick } from "./settings.tsx";
import { updateDatabase, useDatabasePage } from "./store.ts";
import { nextColor, TYPE_ICONS } from "./values.tsx";
import { Badge } from "@/components/fluid/badge";
import { Checkbox } from "@/components/fluid/checkbox";
import { Input } from "@/components/fluid/input";

/** A text, number, link or date field that saves when it is left (or on Enter), not at every key. */
function Field({ type, value, onChange, label }: { type: "text" | "number" | "url" | "date"; value: unknown; onChange(v: unknown): void; label: string }) {
  const shown = value === undefined || value === null ? "" : String(value);
  const [draft, setDraft] = useState(shown);
  useEffect(() => setDraft(shown), [shown]);
  const parse = (s: string) => (s === "" ? null : type === "number" ? Number(s) : s);
  const commit = () => draft !== shown && onChange(parse(draft));
  return (
    <Input
      size="compact"
      type={type === "url" ? "url" : type}
      value={draft}
      placeholder="Empty"
      aria-label={label}
      className="border-transparent bg-transparent shadow-none hover:bg-accent focus-visible:bg-background"
      onChange={(e) => {
        setDraft(e.target.value);
        // The number field's −/+ change it without focusing it, so no blur will come to save that.
        if (document.activeElement !== e.target) onChange(parse(e.target.value));
      }}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
    />
  );
}

function Editor({ p, value, set, addOption }: { p: DbProperty; value: unknown; set(v: unknown): void; addOption(v: string): void }) {
  if (p.type === "checkbox") return <Checkbox checked={value === true} onCheckedChange={(v) => set(v)} aria-label={p.name} className="mx-2.5" />;
  if (p.type === "select")
    return (
      <Pick
        className="w-full border-transparent bg-transparent shadow-none hover:bg-accent"
        label={p.name}
        value={typeof value === "string" ? value : ""}
        options={[{ value: "", label: "Empty" }, ...(p.options ?? []).map((o) => ({ value: o.value, label: o.value }))]}
        onChange={(v) => set(v || null)}
      />
    );
  if (p.type === "multi") {
    const list = Array.isArray(value) ? (value as string[]) : [];
    const rest = (p.options ?? []).filter((o) => !list.includes(o.value));
    return (
      <div className="flex min-h-8 flex-wrap items-center gap-1 px-2">
        {list.map((v) => (
          <Badge key={v} color={p.options?.find((o) => o.value === v)?.color ?? "gray"}>
            {v}
            <button type="button" aria-label={`Remove ${v}`} className="-me-1 rounded-full hover:opacity-70" onClick={() => set(list.filter((x) => x !== v))}>
              <XIcon className="size-3" />
            </button>
          </Badge>
        ))}
        <AddOption options={rest.map((o) => o.value)} onPick={(v) => (p.options?.some((o) => o.value === v) || addOption(v), set([...list, v]))} />
      </div>
    );
  }
  return <Field type={p.type} value={value} onChange={set} label={p.name} />;
}

/** A field that picks one of the options, or adds what's typed as a new one. */
function AddOption({ options, onPick }: { options: string[]; onPick(v: string): void }) {
  const [text, setText] = useState("");
  const id = useId();
  return (
    <>
      <input
        list={id}
        value={text}
        placeholder="Add…"
        maxLength={200}
        aria-label="Add an option"
        className="h-6 w-24 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !text.trim()) return;
          onPick(text.trim());
          setText("");
        }}
      />
      <datalist id={id}>
        {options.map((o) => (
          <option key={o} value={o} />
        ))}
      </datalist>
    </>
  );
}

/** A database page's values for its database's own properties, under its title: what a row's cells say, edited here too. */
export function RowProperties({ pageId, databaseId, onEdit }: { pageId: string; databaseId: string; onEdit?(): void }) {
  const db = useDatabasePage(databaseId);
  const properties = db?.database?.properties ?? [];
  if (!db?.database || !properties.length) return null;
  const key = rowKey("page", pageId);
  const values = db.database.values[key] ?? {};
  const set = (p: DbProperty, v: unknown) =>
    (onEdit?.(),
    updateDatabase(databaseId, (d) => ({ ...d, values: { ...d.values, [key]: { ...d.values[key], [p.id]: (Array.isArray(v) && !v.length ? null : v) as never } } })));
  const addOption = (p: DbProperty, v: string) =>
    updateDatabase(databaseId, (d) => ({ ...d, properties: d.properties.map((x) => (x.id === p.id ? { ...x, options: [...(x.options ?? []), { value: v, color: nextColor(x.options?.length ?? 0) }] } : x)) }));
  return (
    <div className="mt-4 grid gap-0.5 border-b pb-4" aria-label={`Properties in ${pageTitle(db)}`}>
      {properties.map((p) => {
        const Icon = TYPE_ICONS[p.type];
        return (
          <div key={p.id} className="grid grid-cols-[10rem_1fr] items-center gap-2 text-sm">
            <span className="flex min-w-0 items-center gap-2 px-1 text-muted-foreground">
              <Icon className="size-4 shrink-0" />
              <span className="truncate">{p.name}</span>
            </span>
            <Editor p={p} value={values[p.id]} set={(v) => set(p, v)} addOption={(v) => addOption(p, v)} />
          </div>
        );
      })}
    </div>
  );
}
