import { Node, type Editor as Tiptap, type Range } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { EllipsisIcon, ExternalLinkIcon, LayersIcon, Table2Icon, Trash2Icon } from "lucide-react";
import { api } from "../../api.ts";
import { PageIcon } from "../backlinks.tsx";
import type { MenuItem } from "../menu.tsx";
import { currentPages, openPage, pageTitle } from "../pages.ts";
import { Database, layoutIcon } from "./database.tsx";
import { useDatabasePage } from "./store.ts";
import { Button } from "@/components/fluid/button";
import { DropdownContent, DropdownMenu, DropdownSeparator, DropdownTrigger } from "@/components/fluid/dropdown";
import { MenuItem as Item } from "@/components/fluid/menu-item";

const encode = (id: string) => id.replace(/[\s\]%|]/g, encodeURIComponent);
const decode = (id: string) => {
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
};
const PATTERN = /^!\[\[page:([^\]\s|]+)(?:\|([^\]\s|]+))?\]\][^\S\n]*(?:\n+|$)/;

/** The block's own menu: show every view or only one, open the database, remove the block. */
function Menu({ id, view, set, remove }: { id: string; view?: string; set(view?: string): void; remove(): void }) {
  const page = useDatabasePage(id);
  const views = page?.database?.views ?? [];
  let i = 0;
  return (
    <DropdownMenu>
      <DropdownTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Database block options" title="Options" className="text-muted-foreground" />}>
        <EllipsisIcon />
      </DropdownTrigger>
      <DropdownContent align="end" className="w-60">
        <Item index={i++} icon={LayersIcon} label="Show every view" checked={!view} onSelect={() => set(undefined)} />
        {views.map((v) => (
          <Item key={v.id} index={i++} icon={layoutIcon(v.layout)} label={`Show only “${v.name}”`} checked={view === v.id} onSelect={() => set(v.id)} />
        ))}
        <DropdownSeparator />
        <Item index={i++} icon={ExternalLinkIcon} label="Open database" onSelect={() => openPage(id)} />
        <Item index={i++} icon={Trash2Icon} label="Remove from page" destructive onSelect={remove} />
      </DropdownContent>
    </DropdownMenu>
  );
}

function Embed({ node, updateAttributes, deleteNode }: ReactNodeViewProps) {
  const id: string = node.attrs.id;
  const view: string | undefined = node.attrs.view ?? undefined;
  const page = useDatabasePage(id);
  return (
    <NodeViewWrapper
      data-ref
      contentEditable={false}
      className="database-embed group/db relative my-3 select-none"
      // As wide as the pane allows, centred on the text column: a table needs the room.
      style={{ width: "min(calc(100cqw - 3rem), 72rem)", marginInline: "calc((100% - min(calc(100cqw - 3rem), 72rem)) / 2)" }}
    >
      <div className="flex items-center gap-1">
        <button type="button" className="flex min-w-0 items-center gap-2 rounded-md px-1 py-0.5 font-medium hover:bg-accent" onClick={() => openPage(id)}>
          {page ? <PageIcon page={page} className="size-5" /> : <Table2Icon className="size-5 text-muted-foreground" />}
          <span className="truncate">{page ? pageTitle(page) : page === null ? "Removed database" : "Database"}</span>
        </button>
        <div className="ms-auto opacity-0 transition-opacity group-hover/db:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
          <Menu id={id} view={view} set={(v) => updateAttributes({ view: v ?? null })} remove={deleteNode} />
        </div>
      </div>
      {page !== null && <Database id={id} only={view} embedded />}
    </NodeViewWrapper>
  );
}

/** A database shown in a document, written `![[page:<id>]]`, or `![[page:<id>|<view id>]]` for one of its views, alone on its line. */
export const DatabaseEmbed = Node.create({
  name: "databaseEmbed",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes: () => ({
    id: { default: "", parseHTML: (el) => el.getAttribute("data-database-embed"), renderHTML: (a) => ({ "data-database-embed": a.id }) },
    view: { default: null, parseHTML: (el) => el.getAttribute("data-view"), renderHTML: (a) => (a.view ? { "data-view": a.view } : {}) },
  }),
  parseHTML: () => [{ tag: "div[data-database-embed]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", HTMLAttributes],
  addNodeView: () => ReactNodeViewRenderer(Embed, { stopEvent: () => true }),
  markdownTokenizer: {
    name: "databaseEmbed",
    level: "block",
    start: (src: string) => src.search(/^!\[\[page:/m),
    tokenize: (src: string) => {
      const m = PATTERN.exec(src);
      return m ? { type: "databaseEmbed", raw: m[0], id: m[1], view: m[2] } : undefined;
    },
  },
  parseMarkdown: (token) => ({ type: "databaseEmbed", attrs: { id: decode(token.id), view: token.view ? decode(token.view) : null } }),
  renderMarkdown: (node) => `![[page:${encode(node.attrs?.id ?? "")}${node.attrs?.view ? `|${encode(node.attrs.view)}` : ""}]]`,
});

/** Inserts at range, followed through any edit made while the database is created. */
async function insertNew(editor: Tiptap, range: Range, parentId: string, pageId: () => string | undefined) {
  editor.chain().focus().deleteRange(range).run();
  let at = range.from;
  const follow = ({ transaction }: { transaction: Transaction }) => void (at = transaction.mapping.map(at));
  editor.on("transaction", follow);
  const { id } = await api("POST /api/pages", { body: { parentId, kind: "database", title: "Untitled database" } }).finally(() => editor.off("transaction", follow));
  if (!editor.isDestroyed && pageId() === parentId) editor.commands.insertContentAt(at, { type: "databaseEmbed", attrs: { id } });
}

/** The "/" menu's database rows: a new database inside this page, and a view of each one there is. */
export function databaseItems(query: string, parentId: string | undefined, pageId: () => string | undefined): { aliases: string[]; item: MenuItem }[] {
  const fresh = parentId
    ? [{ aliases: ["database", "table", "board", "gallery", "chart", "collection"], item: { key: "database", group: "Suggested", label: "Database", icon: <Table2Icon />, run: (e: Tiptap, r: Range) => void insertNew(e, r, parentId, pageId) } satisfies MenuItem }]
    : [];
  if (!query.trim()) return fresh;
  // The pages the app already holds, so the menu's own commands never wait on the server.
  const pages = currentPages() ?? [];
  const linked = pages
    .filter((p) => p.kind === "database" && p.id !== parentId && pageTitle(p).toLowerCase().includes(query.trim().toLowerCase().replace(/^(view( of)?|linked|database|embed)\s*/, "")))
    .slice(0, 8)
    .map((p) => ({
      aliases: ["linked", "view", "database", "embed", pageTitle(p)],
      item: {
        key: `database:${p.id}`,
        group: "Databases",
        label: `View of ${pageTitle(p)}`,
        icon: <PageIcon page={p} />,
        run: (e: Tiptap, r: Range) => void e.chain().focus().insertContentAt(r, { type: "databaseEmbed", attrs: { id: p.id } }).run(),
      } satisfies MenuItem,
    }));
  return [...fresh, ...linked];
}
