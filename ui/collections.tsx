import { EllipsisIcon, LibraryIcon, PencilIcon, PlusIcon, Share2Icon, Trash2Icon, XIcon, type LucideIcon } from "lucide-react";
import { useState, useSyncExternalStore, type ReactElement } from "react";
import type { CustomCollection } from "../src/contracts.ts";
import { api } from "./api.ts";
import { ConfirmPopup } from "./controls.tsx";
import { Choice } from "./filters.tsx";
import { ShareDialog, type ShareRequest } from "./share.tsx";
import { PILL } from "./tags.tsx";
import { AlertDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/fluid/button";
import { DropdownContent, DropdownEmpty, DropdownMenu, DropdownSearch, DropdownTrigger } from "@/components/fluid/dropdown";
import { MenuItem } from "@/components/fluid/menu-item";
import { SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem } from "@/components/fluid/sidebar";

let collections: CustomCollection[] = [];
const listeners = new Set<() => void>();

/** The user's own collections, shared by the sidebar, the filter bar and every menu. Reloaded on the server's "collections" event. */
export const loadCollections = () =>
  api("GET /api/collections").then((next) => {
    collections = next;
    listeners.forEach((l) => l());
  });
export const useCollections = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => collections);
const create = (name: string) => api("POST /api/collections", { body: { name } }).then((c) => (void loadCollections(), c));

type Option = { id: string; name: string };

/** A menu's searchable list: pick one, or type a name that isn't there to create it. checked marks the ones already applied. */
export function PickItems({ options, icon, checked, onPick, onCreate }: { options: Option[]; icon: LucideIcon; checked?(id: string): boolean; onPick(id: string): void; onCreate(name: string): void }) {
  const [query, setQuery] = useState("");
  const q = query.trim();
  const shown = options.filter((o) => o.name.toLowerCase().includes(q.toLowerCase()));
  const fresh = q && !options.some((o) => o.name.toLowerCase() === q.toLowerCase());
  return (
    <>
      <DropdownSearch
        value={query}
        onValueChange={setQuery}
        placeholder="Find or create…"
        // Enter takes the typed name: a new one is created, else the first match is picked.
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !q) return;
          if (fresh) onCreate(q);
          else if (shown[0]) onPick(shown[0].id);
          setQuery("");
        }}
      />
      {shown.map((o, i) => (
        <MenuItem key={o.id} index={i} icon={icon} label={o.name} checked={checked?.(o.id)} onSelect={() => onPick(o.id)} />
      ))}
      {fresh && <MenuItem index={shown.length} icon={PlusIcon} label={`Create “${q}”`} onSelect={() => onCreate(q)} />}
      {!shown.length && !fresh && <DropdownEmpty>Type a name to create one</DropdownEmpty>}
    </>
  );
}

/** The collections as menu items; except leaves one out (the one a move starts from). */
export function CollectionItems({ checked, except, onPick }: { checked?(id: string): boolean; except?: string; onPick(id: string): void }) {
  const options = useCollections().filter((c) => c.id !== except);
  return <PickItems options={options} icon={LibraryIcon} checked={checked} onPick={onPick} onCreate={(name) => void create(name).then((c) => onPick(c.id))} />;
}

/** The detail pane's collections: a "+" that toggles membership, then the ones it is in as pills: open one to move the post, or remove it. */
export function CollectionPicker({ value, onAdd, onRemove, onMove }: { value: string[]; onAdd(id: string): void; onRemove(id: string): void; onMove(from: string, to: string): void }) {
  const mine = useCollections().filter((c) => value.includes(c.id));
  const trigger: ReactElement = mine.length ? (
    <Button id="collections" variant="ghost" size="icon-xs" className="rounded-full text-muted-foreground" aria-label="Add to collection" />
  ) : (
    <Button id="collections" variant="ghost" size="compact" leadingIcon={PlusIcon} className="-ms-2 rounded-full text-muted-foreground" />
  );
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <DropdownMenu>
        <DropdownTrigger render={trigger}>{mine.length ? <PlusIcon /> : "Add to collection"}</DropdownTrigger>
        <DropdownContent align="start" className="w-60" checkedIndices={[]}>
          <CollectionItems checked={(id) => value.includes(id)} onPick={(id) => (value.includes(id) ? onRemove : onAdd)(id)} />
        </DropdownContent>
      </DropdownMenu>
      {mine.map((c) => (
        <span key={c.id} className={PILL}>
          <DropdownMenu>
            <DropdownTrigger render={<button type="button" aria-label={`Move from ${c.name} to`} className="flex min-w-0 items-center gap-1.5" />}>
              <LibraryIcon aria-hidden className="-ms-0.5 size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{c.name}</span>
            </DropdownTrigger>
            <DropdownContent align="start" className="w-60" checkedIndices={[]}>
              <CollectionItems except={c.id} onPick={(to) => onMove(c.id, to)} />
            </DropdownContent>
          </DropdownMenu>
          <button type="button" aria-label={`Remove from ${c.name}`} className="-me-1 grid size-4 place-items-center rounded-full text-muted-foreground hover:text-foreground" onClick={() => onRemove(c.id)}>
            <XIcon className="size-3" />
          </button>
        </span>
      ))}
    </div>
  );
}

export const NEW = "#new";

/** A sidebar row being named in place: Enter or leaving it keeps the name, Escape puts the old one back. */
export function NameRow({ icon: Icon, label, value, onDone }: { icon: LucideIcon; label: string; value?: string; onDone(value: string): void }) {
  return (
    <SidebarMenuItem>
      <div className="flex h-8 items-center gap-2 rounded-lg bg-sidebar-accent px-2 text-sm">
        <Icon className="size-4 shrink-0 text-muted-foreground" />
        <input
          autoFocus
          aria-label={label}
          placeholder={label}
          defaultValue={value}
          className="min-w-0 flex-1 bg-transparent outline-hidden placeholder:text-muted-foreground"
          onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => onDone(e.currentTarget.value.trim())}
          onKeyDown={(e) => {
            if (e.key === "Escape") e.currentTarget.value = value ?? "";
            if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
          }}
        />
      </div>
    </SidebarMenuItem>
  );
}

/** The sidebar's "Collections": each one to open, rename or delete, and a "+" that names a new one in place. */
export function CollectionsGroup({ selected, onPick }: { selected?: string; onPick(id: string): void }) {
  const list = useCollections();
  const [naming, setNaming] = useState<string>(); // a collection's id, or NEW
  const [deleting, setDeleting] = useState<CustomCollection>();
  const [sharing, setSharing] = useState<ShareRequest>();
  const name = (value: string, c?: CustomCollection) => {
    setNaming(undefined);
    if (!value || value === c?.name) return;
    if (c) void api("PATCH /api/collections/:id", { id: c.id, body: { name: value } }).then(loadCollections);
    else void create(value).then((c) => onPick(c.id));
  };
  const field = (c?: CustomCollection) => <NameRow key={c?.id ?? NEW} icon={LibraryIcon} label="Collection name" value={c?.name} onDone={(value) => name(value, c)} />;
  return (
    <SidebarGroup>
      <div className="flex items-center">
        <SidebarGroupLabel>Collections</SidebarGroupLabel>
        <Button variant="ghost" size="icon-xs" className="ms-auto me-1 text-muted-foreground hover:text-foreground" aria-label="New collection" title="New collection" onClick={() => setNaming(NEW)}>
          <PlusIcon />
        </Button>
      </div>
      <SidebarMenu className="gap-0 empty:hidden">
        {list.map((c) =>
          naming === c.id ? (
            field(c)
          ) : (
            <SidebarMenuItem key={c.id}>
              <SidebarMenuButton icon={LibraryIcon} isActive={selected === c.id} aria-pressed={selected === c.id} onClick={() => onPick(c.id)}>
                <Choice name={c.name} count={c.count} />
              </SidebarMenuButton>
              <DropdownMenu>
                <SidebarMenuAction showOnHover render={<DropdownTrigger />} aria-label={`More for ${c.name}`} title="More">
                  <EllipsisIcon />
                </SidebarMenuAction>
                <DropdownContent align="start" className="w-44">
                  <MenuItem index={0} icon={PencilIcon} label="Rename" onSelect={() => setNaming(c.id)} />
                  <MenuItem index={1} icon={Share2Icon} label="Share…" onSelect={() => setSharing({ target: { kind: "custom", targetId: c.id }, name: c.name, count: c.count })} />
                  <MenuItem index={2} icon={Trash2Icon} label="Delete" destructive onSelect={() => setDeleting(c)} />
                </DropdownContent>
              </DropdownMenu>
            </SidebarMenuItem>
          ),
        )}
        {naming === NEW && field()}
      </SidebarMenu>
      <ShareDialog request={sharing} onClose={() => setSharing(undefined)} />
      <AlertDialog open={!!deleting} onOpenChange={(open) => !open && setDeleting(undefined)}>
        <ConfirmPopup question={`Delete “${deleting?.name}”?`} description="Its posts stay in your library.">
          <Button
            variant="destructive"
            onClick={() => {
              void api("DELETE /api/collections/:id", { id: deleting!.id }).then(loadCollections);
              if (selected === deleting!.id) onPick("");
              setDeleting(undefined);
            }}
          >
            Delete collection
          </Button>
        </ConfirmPopup>
      </AlertDialog>
    </SidebarGroup>
  );
}
