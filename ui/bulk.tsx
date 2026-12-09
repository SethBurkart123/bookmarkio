import { ArchiveIcon, CircleCheckIcon, InboxIcon, PlusIcon, TagIcon, Trash2Icon, XIcon } from "lucide-react";
import { useState, type HTMLAttributes, type ReactElement, type ReactNode } from "react";
import type { Bookmark, BulkEdit } from "../src/contracts.ts";
import { api } from "./api.ts";
import { ConfirmPopup } from "./controls.tsx";
import { IconButton } from "./detail.tsx";
import { useAction, useCaps } from "./shortcuts.ts";
import { TagMark, type Tag } from "./tags.tsx";
import { AlertDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/fluid/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/fluid/context-menu";
import { DropdownContent, DropdownEmpty, DropdownMenu, DropdownSearch, DropdownSeparator, DropdownSub, DropdownSubContent, DropdownSubTrigger, DropdownTrigger } from "@/components/fluid/dropdown";
import { MenuItem } from "@/components/fluid/menu-item";

export type Edit = Omit<BulkEdit, "ids">;

/** Changes posts on the server, then tells the open views, which apply it to the rows they show. */
export function bulk(edit: BulkEdit) {
  return api("POST /api/bookmarks/bulk", { body: edit }).then(() => {
    dispatchEvent(new CustomEvent("bookmarkest:edit", { detail: edit }));
    dispatchEvent(new Event("bookmarkest:tags")); // the sidebar's counts moved
  });
}

/** A post as it is after the edit, without asking the server again. */
export const applyEdit = <B extends Bookmark>(b: B, e: Edit): B => ({
  ...b,
  tags: [...new Set([...b.tags, ...(e.addTags ?? [])])].filter((t) => !e.removeTags?.includes(t)),
  archived: e.archived ?? b.archived,
});

/** A row of the feed, grid or table, by the element in it. */
export const rowId = (el: EventTarget | null) => {
  const row = (el as Element).closest?.<HTMLElement>("article[data-id], tr[data-row-id]");
  return row?.dataset.id ?? row?.dataset.rowId;
};

/** A menu's searchable list of tags: pick one, or type a name that isn't there to create it. checked marks the ones already applied. */
function PickItems({ options, checked, onPick, onCreate }: { options: Tag[]; checked?(name: string): boolean; onPick(name: string): void; onCreate(name: string): void }) {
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
          else if (shown[0]) onPick(shown[0].name);
          setQuery("");
        }}
      />
      {shown.map((o, i) => (
        <MenuItem key={o.name} index={i} leading={<span className="grid size-4 place-items-center"><TagMark {...o} /></span>} label={o.name} checked={checked?.(o.name)} onSelect={() => onPick(o.name)} />
      ))}
      {fresh && <MenuItem index={shown.length} icon={PlusIcon} label={`Create “${q}”`} onSelect={() => onCreate(q)} />}
      {!shown.length && !fresh && <DropdownEmpty>Type a name to create one</DropdownEmpty>}
    </>
  );
}

type Props = {
  /** The posts shown, by id, with their latest edits. */
  get(id: string): Bookmark | undefined;
  picked: Set<string>;
  onPick(ids: string[]): void;
  /** The open post: what the keys act on when nothing is picked. */
  selected?: string;
  tags: Tag[];
  /** The list, which a right-click on a row opens the menu over. */
  children: ReactElement<HTMLAttributes<HTMLElement>>;
};

/** What can be done to posts: the right-click menu on a row, the bar over a selection, and the keys for archiving and deleting them. */
export function Actions({ get, picked, onPick, selected, tags, children }: Props) {
  const [aimed, setAimed] = useState<string[]>([]);
  const [deleting, setDeleting] = useState<string[]>();
  const posts = (ids: string[]) => ids.flatMap((id) => get(id) ?? []);
  const shown = [...picked].filter((id) => get(id));
  const current = () => (shown.length ? shown : selected ? [selected] : []);
  const archive = (ids: string[]) => void bulk({ ids, archived: !posts(ids).every((b) => b.archived) });

  const ids = current();
  useAction("archive", ids.length ? () => archive(ids) : undefined);
  useAction("delete", ids.length ? () => setDeleting(ids) : undefined);
  const select = useCaps("select");

  // A right-click on a picked row acts on every picked one; on any other row, on that row alone.
  const aim = (e: { target: EventTarget }) => {
    const id = rowId(e.target);
    if (id) setAimed(picked.has(id) ? shown : [id]);
  };
  const one = aimed.length === 1 && aimed[0]!;
  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger
          render={children}
          filter={(t) => !!rowId(t) && !t.closest("a[href]")}
          onContextMenu={aim}
          onKeyDown={(e) => (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) && aim(e)}
        />
        <ContextMenuContent className="w-56">
          {one && <MenuItem index={0} icon={CircleCheckIcon} label={picked.has(one) ? "Deselect" : "Select"} shortcut={select} onSelect={() => onPick(picked.has(one) ? shown.filter((id) => id !== one) : [...shown, one])} />}
          <Menu ids={aimed} posts={posts(aimed)} tags={tags} first={one ? 1 : 0} sub onArchive={() => archive(aimed)} onDelete={() => setDeleting(aimed)} />
        </ContextMenuContent>
      </ContextMenu>

      <SelectionBar noun="post" count={shown.length} onClear={() => onPick([])}>
        <Menu ids={shown} posts={posts(shown)} tags={tags} onArchive={() => archive(shown)} onDelete={() => setDeleting(shown)} />
      </SelectionBar>

      <DeleteConfirm
        question={deleting && (deleting.length === 1 ? "Delete this post?" : `Delete ${deleting.length} posts?`)}
        description="Their tags and notes go with them."
        onClose={() => setDeleting(undefined)}
        onConfirm={() => void bulk({ ids: deleting!, delete: true })}
      />
    </>
  );
}

/** The bar over a selection: how many are picked, the actions that apply to them, and a way to clear them. */
export function SelectionBar({ noun, count, onClear, children }: { noun: string; count: number; onClear(): void; children: ReactNode }) {
  if (!count) return null;
  return (
    <div role="toolbar" aria-label={`Selected ${noun}s`} className="absolute inset-x-0 bottom-4 z-30 mx-auto flex w-fit max-w-[calc(100%-2rem)] items-center gap-0.5 rounded-full border bg-popover p-1 ps-4 shadow-lg">
      <span className="me-2 whitespace-nowrap font-medium text-sm tabular-nums">{count} selected</span>
      {children}
      <IconButton label="Clear selection" onClick={onClear}>
        <XIcon />
      </IconButton>
    </div>
  );
}

/** Asks before deleting; open while there is a question. */
export function DeleteConfirm({ question, description, onClose, onConfirm }: { question?: string; description?: string; onClose(): void; onConfirm(): void }) {
  return (
    <AlertDialog open={!!question} onOpenChange={(open) => open || onClose()}>
      <ConfirmPopup question={question ?? ""} description={description}>
        <Button variant="destructive" onClick={() => (onConfirm(), onClose())}>
          Delete
        </Button>
      </ConfirmPopup>
    </AlertDialog>
  );
}

type MenuProps = { ids: string[]; posts: Bookmark[]; tags: Tag[]; onArchive(): void; onDelete(): void };

/**
 * The actions on some posts, twice over: as a context menu's items (sub, numbered from first) or as the selection bar's buttons.
 * Tags are toggles: picking one every post has takes it off them all, any other puts it on them all.
 */
function Menu({ ids, posts, tags, sub, first = 0, onArchive, onDelete }: MenuProps & { sub?: boolean; first?: number }) {
  const every = (has: (b: Bookmark) => boolean) => posts.length > 0 && posts.every(has);
  const edit = (e: Edit) => void bulk({ ids, ...e });
  const inTag = (name: string) => every((b) => b.tags.includes(name));
  const archived = every((b) => !!b.archived);
  // A list of toggles opens with checkedIndices, which makes its rows checkboxes that stay open as they toggle.
  const lists: [icon: typeof TagIcon, label: string, items: ReactNode, toggles?: number[]][] = [
    [TagIcon, "Tag", <PickItems options={tags} checked={inTag} onPick={(t) => edit(inTag(t) ? { removeTags: [t] } : { addTags: [t] })} onCreate={(t) => edit({ addTags: [t] })} />, []],
  ];
  const archiveLabel = archived ? "Move to Inbox" : "Archive";
  const [archiveKeys, deleteKeys] = [useCaps("archive"), useCaps("delete")];
  const listKeys: Record<string, readonly string[]> = { Tag: useCaps("tag") };
  const ArchiveGlyph = archived ? InboxIcon : ArchiveIcon;

  if (sub)
    return (
      <>
        <MenuItem index={first} icon={ArchiveGlyph} label={archiveLabel} shortcut={archiveKeys} onSelect={onArchive} />
        {lists.map(([icon, label, items, toggles], i) => (
          <DropdownSub key={label}>
            <DropdownSubTrigger index={first + 1 + i} icon={icon} label={label} />
            <DropdownSubContent className="w-60" checkedIndices={toggles}>
              {items}
            </DropdownSubContent>
          </DropdownSub>
        ))}
        <DropdownSeparator />
        <MenuItem index={first + 1 + lists.length} icon={Trash2Icon} label="Delete" destructive shortcut={deleteKeys} onSelect={onDelete} />
      </>
    );
  return (
    <>
      {lists.map(([icon, label, items, toggles]) => (
        <DropdownMenu key={label}>
          <DropdownTrigger render={<Button variant="ghost" size="compact" leadingIcon={icon} className="rounded-full" shortcut={listKeys[label]} data-list={label} />}><span className="max-sm:sr-only">{label}</span></DropdownTrigger>
          <DropdownContent side="top" className="w-60" checkedIndices={toggles}>
            {items}
          </DropdownContent>
        </DropdownMenu>
      ))}
      <Button variant="ghost" size="compact" leadingIcon={ArchiveGlyph} className="rounded-full" shortcut={archiveKeys} onClick={onArchive}>
        <span className="max-sm:sr-only">{archiveLabel}</span>
      </Button>
      <Button variant="ghost" size="compact" leadingIcon={Trash2Icon} className="rounded-full hover:text-destructive-foreground" shortcut={deleteKeys} onClick={onDelete}>
        <span className="max-sm:sr-only">Delete</span>
      </Button>
    </>
  );
}
