import { Node } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from "@tiptap/react";
import { UserIcon } from "lucide-react";
import { api } from "../api.ts";
import type { MenuItem } from "./menu.tsx";

const openCreator = (plugin: string, author: string) => dispatchEvent(new CustomEvent("bookmarkest:creator", { detail: { plugin, author } }));

function Creator({ node, selected }: ReactNodeViewProps) {
  const { plugin, author } = node.attrs as { plugin: string; author: string };
  return (
    <NodeViewWrapper as="span" className="inline-flex max-w-[40ch] align-baseline">
      <button
        type="button"
        className="inline-flex min-w-0 cursor-pointer items-baseline gap-1 rounded-full border px-2 font-medium text-[0.9375em] leading-[1.5] transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none data-selected:border-ring data-selected:bg-accent"
        data-selected={selected || undefined}
        onClick={() => openCreator(plugin, author)}
      >
        <UserIcon className="size-3.5 shrink-0 self-center text-muted-foreground" />
        <span className="truncate">{author}</span>
      </button>
    </NodeViewWrapper>
  );
}

const encode = (s: string) => s.replace(/[\s\]%]/g, encodeURIComponent);
function decode(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Inline atom chip for a creator; attrs { plugin: string; author: string }; markdown `[[creator:<plugin>:<author>]]`. */
export const creatorMention = Node.create({
  name: "creatorMention",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => ({
    plugin: { default: "", parseHTML: (el) => el.getAttribute("data-plugin"), renderHTML: (a) => ({ "data-plugin": a.plugin }) },
    author: { default: "", parseHTML: (el) => el.getAttribute("data-author"), renderHTML: (a) => ({ "data-author": a.author }) },
  }),
  parseHTML: () => [{ tag: "span[data-creator]" }],
  renderHTML: ({ HTMLAttributes }) => ["span", { ...HTMLAttributes, "data-creator": "" }],
  addNodeView: () => ReactNodeViewRenderer(Creator),
  markdownTokenizer: {
    name: "creatorMention",
    level: "inline",
    start: (src: string) => src.indexOf("[[creator:"),
    tokenize: (src: string) => {
      const m = /^\[\[creator:([^:\]\s]+):([^\]\s]+)\]\]/.exec(src);
      return m ? { type: "creatorMention", raw: m[0], plugin: m[1], author: m[2] } : undefined;
    },
  },
  parseMarkdown: (token) => ({ type: "creatorMention", attrs: { plugin: token.plugin, author: decode(token.author) } }),
  renderMarkdown: (node) => `[[creator:${node.attrs?.plugin}:${encode(node.attrs?.author ?? "")}]]`,
});

/** Rows for the "@" menu, group "Creators": up to 4 creators matching the query, [] when the query is empty. Picking one inserts the chip and a space. */
export async function creatorItems(query: string): Promise<MenuItem[]> {
  if (!query.trim()) return [];
  const rows = await api("GET /api/creators", { query: { q: query, limit: 4 } });
  return rows.map(({ plugin, author, count }) => ({
    key: `creator:${plugin}:${author}`,
    group: "Creators",
    label: author,
    detail: `${count} saved`,
    icon: <UserIcon />,
    run: (editor, range) =>
      void editor.chain().focus().insertContentAt(range, [{ type: "creatorMention", attrs: { plugin, author } }, { type: "text", text: " " }]).run(),
  }));
}
