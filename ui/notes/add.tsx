import { ChevronDownIcon, FileTextIcon, FolderIcon, LinkIcon, PlusIcon } from "lucide-react";
import { useEffect } from "react";
import { createPage } from "./pages.ts";
import { DropdownContent, DropdownMenu, DropdownTrigger } from "@/components/fluid/dropdown";
import { MenuItem } from "@/components/fluid/menu-item";
import { Button } from "@/components/fluid/button";
import { formatShortcut, matchesShortcut, parseShortcut, useIsMac } from "@/components/fluid/command-menu";

/** What Add can make and the combo for each: a modifier combo works from anywhere, a field included. */
export const ADD = { link: "mod+shift+l", page: "mod+shift+e", folder: "mod+shift+f" };

/** The sidebar's Add: a button that adds a link, and a menu beside it for a page or a folder. */
export function AddMenu({ onLink }: { onLink(): void }) {
  const mac = useIsMac();
  useEffect(() => {
    const actions = { link: onLink, page: () => createPage(), folder: () => createPage(undefined, "folder") };
    const onKey = (e: KeyboardEvent) => {
      for (const [name, combo] of Object.entries(ADD)) {
        if (!matchesShortcut(e, parseShortcut(combo))) continue;
        e.preventDefault();
        return actions[name as keyof typeof ADD]();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onLink]);

  return (
    <div className="flex w-full">
      <Button className="min-w-0 flex-1 rounded-e-none" leadingIcon={PlusIcon} shortcut={formatShortcut(ADD.link, mac)} onClick={onLink}>
        Add
      </Button>
      <DropdownMenu>
        <DropdownTrigger render={<Button size="icon" aria-label="More to add" className="rounded-s-none border-s border-foreground/10" />}>
          <ChevronDownIcon />
        </DropdownTrigger>
        <DropdownContent align="end" className="w-52">
          <MenuItem index={0} icon={LinkIcon} label="Link" shortcut={formatShortcut(ADD.link, mac)} onSelect={onLink} />
          <MenuItem index={1} icon={FileTextIcon} label="Page" shortcut={formatShortcut(ADD.page, mac)} onSelect={() => createPage()} />
          <MenuItem index={2} icon={FolderIcon} label="Folder" shortcut={formatShortcut(ADD.folder, mac)} onSelect={() => createPage(undefined, "folder")} />
        </DropdownContent>
      </DropdownMenu>
    </div>
  );
}
