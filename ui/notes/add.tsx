import { ChevronDownIcon, FileTextIcon, FolderIcon, LinkIcon, PlusIcon, Table2Icon } from "lucide-react";
import { createPage } from "./pages.ts";
import { useAction, useCaps } from "../shortcuts.ts";
import { DropdownContent, DropdownMenu, DropdownTrigger } from "@/components/fluid/dropdown";
import { MenuItem } from "@/components/fluid/menu-item";
import { Button } from "@/components/fluid/button";

/** The sidebar's Add: a button that adds a link, and a menu beside it for a page, a database or a folder. */
export function AddMenu({ onLink }: { onLink(): void }) {
  const page = () => createPage();
  const folder = () => createPage(undefined, "folder");
  useAction("add-link", onLink);
  useAction("add-page", page);
  useAction("add-folder", folder);
  const [linkKeys, pageKeys, folderKeys] = [useCaps("add-link"), useCaps("add-page"), useCaps("add-folder")];

  return (
    <div className="flex w-full">
      <Button className="min-w-0 flex-1 rounded-e-none" leadingIcon={PlusIcon} shortcut={linkKeys} onClick={onLink}>
        Add
      </Button>
      <DropdownMenu>
        <DropdownTrigger render={<Button size="icon" aria-label="More to add" className="rounded-s-none border-s border-foreground/10" />}>
          <ChevronDownIcon />
        </DropdownTrigger>
        <DropdownContent align="end" className="w-52">
          <MenuItem index={0} icon={LinkIcon} label="Link" shortcut={linkKeys} onSelect={onLink} />
          <MenuItem index={1} icon={FileTextIcon} label="Page" shortcut={pageKeys} onSelect={page} />
          <MenuItem index={2} icon={Table2Icon} label="Database" onSelect={() => createPage(undefined, "database")} />
          <MenuItem index={3} icon={FolderIcon} label="Folder" shortcut={folderKeys} onSelect={folder} />
        </DropdownContent>
      </DropdownMenu>
    </div>
  );
}
