import { PaletteIcon, PencilIcon, Share2Icon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { api } from "./api.ts";
import { DeleteConfirm } from "./bulk.tsx";
import { Choice } from "./filters.tsx";
import { ShareDialog } from "./share.tsx";
import { Editor, send, TagMark, type Tag } from "./tags.tsx";
import type { TagStyle } from "../src/contracts.ts";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/fluid/context-menu";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/fluid/dialog";
import { DropdownSeparator } from "@/components/fluid/dropdown";
import { MenuItem } from "@/components/fluid/menu-item";
import { SidebarMenuButton, SidebarMenuItem } from "@/components/fluid/sidebar";

type Props = { tag: Tag; pressed: boolean; onPick(name?: string): void };

/** A tag in the sidebar: click to filter by it, right-click to share, restyle, rename or delete it. */
export function TagRow({ tag, pressed, onPick }: Props) {
  const [doing, setDoing] = useState<"share" | "edit" | "rename" | "delete">();
  const [style, setStyle] = useState<TagStyle>(); // what was just picked, until the facets catch up
  const done = () => (setDoing(undefined), setStyle(undefined));

  if (doing === "rename")
    return (
      <SidebarMenuItem>
        <div className="flex h-8 items-center gap-2 rounded-lg bg-sidebar-accent px-2 text-sm">
          <span className="grid size-4 place-items-center">
            <TagMark {...tag} />
          </span>
          <input
            autoFocus
            aria-label="Tag name"
            defaultValue={tag.name}
            className="min-w-0 flex-1 bg-transparent outline-hidden"
            onFocus={(e) => e.currentTarget.select()}
            // Enter or leaving keeps the name, Escape the old one.
            onBlur={(e) => {
              const name = e.currentTarget.value.trim();
              done();
              if (name && name !== tag.name) void api("PATCH /api/tags/:id", { id: tag.name, body: { name } }).then(() => pressed && onPick(name));
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") e.currentTarget.value = tag.name;
              if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
            }}
          />
        </div>
      </SidebarMenuItem>
    );

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger
          render={
            <SidebarMenuItem>
              <SidebarMenuButton aria-pressed={pressed} isActive={pressed} onClick={() => onPick(tag.name)}>
                <span className="grid size-4 place-items-center">
                  <TagMark {...tag} />
                </span>
                <Choice name={tag.name} count={tag.count} />
              </SidebarMenuButton>
            </SidebarMenuItem>
          }
        />
        <ContextMenuContent className="w-44">
          <MenuItem index={0} icon={Share2Icon} label="Share…" onSelect={() => setDoing("share")} />
          <MenuItem index={1} icon={PaletteIcon} label="Edit" onSelect={() => setDoing("edit")} />
          <MenuItem index={2} icon={PencilIcon} label="Rename" onSelect={() => setDoing("rename")} />
          <DropdownSeparator />
          <MenuItem index={3} icon={Trash2Icon} label="Delete" destructive onSelect={() => setDoing("delete")} />
        </ContextMenuContent>
      </ContextMenu>
      <ShareDialog request={doing === "share" ? { target: { kind: "tag", targetId: tag.name }, name: tag.name, count: tag.count } : undefined} onClose={done} />
      <Dialog open={doing === "edit"} onOpenChange={(open) => !open && done()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit “{tag.name}”</DialogTitle>
          </DialogHeader>
          <Editor
            name={tag.name}
            style={style ?? tag}
            onStyle={(next) => {
              setStyle(next);
              void send("PUT", tag.name, { color: next.color ?? null, icon: next.icon ?? null });
            }}
            onDelete={done}
          />
        </DialogContent>
      </Dialog>
      <DeleteConfirm
        question={doing === "delete" ? `Delete “${tag.name}”?` : undefined}
        description={tag.count ? `It comes off ${tag.count} ${tag.count === 1 ? "post" : "posts"}.` : undefined}
        onClose={done}
        onConfirm={() => void send("DELETE", tag.name).then(() => pressed && onPick())}
      />
    </>
  );
}
