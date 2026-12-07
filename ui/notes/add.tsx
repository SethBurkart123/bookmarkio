import { FileTextIcon, FolderIcon, LinkIcon, PlusIcon } from "lucide-react";
import { useEffect } from "react";
import { typing } from "../keys.ts";
import { createPage } from "./pages.ts";
import { DropdownContent, DropdownMenu, DropdownTrigger } from "@/components/fluid/dropdown";
import { MenuItem } from "@/components/fluid/menu-item";
import { Button } from "@/components/ui/button";

/** The sidebar's one Add button: a link, a page or a folder. `p` makes a page from anywhere, as `a` (the top bar's) adds a link. */
export function AddMenu({ onLink }: { onLink(): void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "p" || e.metaKey || e.ctrlKey || e.altKey || typing(e)) return;
      e.preventDefault();
      createPage();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  return (
    <DropdownMenu>
      <DropdownTrigger render={<Button className="w-full justify-start" />}>
        <PlusIcon />
        Add
        <kbd className="ms-auto font-sans text-xs opacity-64">A</kbd>
      </DropdownTrigger>
      <DropdownContent className="w-(--anchor-width)">
        <MenuItem index={0} icon={LinkIcon} label="Link" shortcut="A" onSelect={onLink} />
        <MenuItem index={1} icon={FileTextIcon} label="Page" shortcut="P" onSelect={() => createPage()} />
        <MenuItem index={2} icon={FolderIcon} label="Folder" onSelect={() => createPage(undefined, "folder")} />
      </DropdownContent>
    </DropdownMenu>
  );
}
