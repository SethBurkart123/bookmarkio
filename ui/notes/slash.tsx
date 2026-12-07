import type { ChainedCommands } from "@tiptap/core";
import { Bookmark, Code, FileText, Heading1, Heading2, Heading3, List, ListOrdered, ListTodo, Minus, Quote, Type } from "lucide-react";
import { api } from "../api.ts";
import { type MenuItem, menu } from "./menu.tsx";
import { openPage } from "./pages.ts";
import { pickBookmark } from "./references.tsx";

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
];

const BOOKMARK = {
  aliases: ["link", "post", "embed", "card"],
  item: { key: "bookmark", group: SUGGESTED, label: "Bookmark", icon: <Bookmark />, run: pickBookmark } satisfies MenuItem,
};

const page = (parentId: string) => ({
  aliases: ["subpage", "new page", "doc"],
  item: {
    key: "page",
    group: SUGGESTED,
    label: "Page",
    icon: <FileText />,
    run: async (editor, range) => {
      editor.chain().focus().deleteRange(range).run();
      const { id } = await api("POST /api/pages", { body: { parentId } });
      editor.chain().focus().insertContent({ type: "pageLink", attrs: { id } }).run();
      openPage(id);
    },
  } satisfies MenuItem,
});

/** The "/" menu. pageId is read when the menu opens, so it follows the page the editor shows; none means no "Page" item. */
export const slash = (pageId: () => string | undefined) =>
  menu({
    name: "slash",
    char: "/",
    placeholder: "Type to search",
    items: (query) => {
      const id = pageId();
      const q = query.toLowerCase();
      return [BOOKMARK, ...(id ? [page(id)] : []), ...BLOCKS]
        .filter(({ item, aliases }) => [item.label, ...aliases].some((s) => s.toLowerCase().includes(q)))
        .map(({ item }) => item);
    },
  });
