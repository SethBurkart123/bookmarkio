import type { ChainedCommands } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { Code, FileText, Heading1, Heading2, Heading3, List, ListOrdered, ListTodo, Minus, Paperclip, Quote, Table, Type } from "lucide-react";
import { api } from "../api.ts";
import { DISPLAYS } from "./display.tsx";
import { type MenuItem, menu } from "./menu.tsx";
import { openPage } from "./pages.ts";
import { pickBookmark } from "./references.tsx";
import { databaseItems } from "./database/embed.tsx";
import { pickFiles } from "./upload.tsx";

const SUGGESTED = "Suggested";
const BASIC = "Basic blocks";

/** A basic block: the typed "/query" is replaced by the block. */
const block = (
  label: string,
  icon: MenuItem["icon"],
  hint: string | undefined,
  aliases: string[],
  apply: (chain: ChainedCommands) => ChainedCommands,
) => ({
  aliases,
  item: {
    key: label,
    group: BASIC,
    label,
    icon,
    hint,
    run: (editor, range) => void apply(editor.chain().focus().deleteRange(range)).run(),
  } satisfies MenuItem,
});

const BLOCKS = [
  block("Text", <Type />, undefined, ["paragraph", "p"], (c) => c.setParagraph()),
  block("Heading 1", <Heading1 />, "#", ["h1", "title"], (c) => c.setHeading({ level: 1 })),
  block("Heading 2", <Heading2 />, "##", ["h2", "subtitle"], (c) => c.setHeading({ level: 2 })),
  block("Heading 3", <Heading3 />, "###", ["h3"], (c) => c.setHeading({ level: 3 })),
  block("Bulleted list", <List />, "-", ["bullet", "ul", "unordered"], (c) => c.toggleBulletList()),
  block("Numbered list", <ListOrdered />, "1.", ["ol", "ordered", "number"], (c) => c.toggleOrderedList()),
  block("To-do list", <ListTodo />, "[]", ["todo", "task", "checkbox"], (c) => c.toggleTaskList()),
  block("Quote", <Quote />, ">", ["blockquote", "citation"], (c) => c.setBlockquote()),
  block("Divider", <Minus />, "---", ["hr", "rule", "line", "separator"], (c) => c.setHorizontalRule()),
  block("Code block", <Code />, "```", ["code", "pre", "snippet"], (c) => c.setCodeBlock()),
  block("Table", <Table />, undefined, ["grid", "sheet", "spreadsheet", "columns"], (c) => c.insertTable()),
];

/** One row per display: each opens the "@" search, and the bookmark picked there is shown in that display. */
const BOOKMARKS = DISPLAYS.map(({ label, icon: Icon }, i) => ({
  aliases: ["bookmark", "link", "post", ...(i ? ["embed", "card"] : [])],
  item: { key: `bookmark ${label}`, group: "Bookmark", label, icon: <Icon />, run: (editor, range) => pickBookmark(editor, range, i) } satisfies MenuItem,
}));

const page = (parentId: string, pageId: () => string | undefined) => ({
  aliases: ["subpage", "new page", "doc"],
  item: {
    key: "page",
    group: SUGGESTED,
    label: "Page",
    icon: <FileText />,
    run: async (editor, range) => {
      editor.chain().focus().deleteRange(range).run();
      // The link goes where "/page" was typed, followed through whatever the user does while the page is created.
      let at = range.from;
      const follow = ({ transaction }: { transaction: Transaction }) => void (at = transaction.mapping.map(at));
      editor.on("transaction", follow);
      const { id } = await api("POST /api/pages", { body: { parentId } }).finally(() => editor.off("transaction", follow));
      if (!editor.isDestroyed && pageId() === parentId) editor.commands.insertContentAt(at, { type: "pageLink", attrs: { id } });
      openPage(id);
    },
  } satisfies MenuItem,
});

const FILE = {
  aliases: ["image", "upload", "photo", "picture", "attachment", "media"],
  item: {
    key: "file",
    group: SUGGESTED,
    label: "File",
    icon: <Paperclip />,
    run: (editor, range) => {
      editor.chain().focus().deleteRange(range).run();
      pickFiles(editor);
    },
  } satisfies MenuItem,
};

/** The "/" menu. pageId is read when the menu opens, so it follows the page the editor shows; none means no "Page" item. */
export const slash = (pageId: () => string | undefined) =>
  menu({
    name: "slash",
    char: "/",
    placeholder: "Type to search",
    // Local, so not async: the menu then filters on every keystroke instead of waiting with the last query's rows.
    items: (query, editor) => {
      const id = pageId();
      const q = query.toLowerCase();
      // A cell takes any block but another table or a database, both too wide for it.
      const inCell = editor.isActive("table");
      const blocks = inCell ? BLOCKS.filter(({ item }) => item.key !== "Table") : BLOCKS;
      const databases = inCell ? [] : databaseItems(query, id, pageId);
      return [...BOOKMARKS, ...(id ? [page(id, pageId)] : []), ...databases, FILE, ...blocks]
        // A view of a database is already matched on its name ("linked Reading" finds Reading); the rest by label or alias.
        .filter(({ item, aliases }) => item.key.startsWith("database:") || [item.label, ...aliases].some((s) => s.toLowerCase().includes(q)))
        .map(({ item }) => item);
    },
  });
