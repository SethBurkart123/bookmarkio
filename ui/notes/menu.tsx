import { shift, size } from "@floating-ui/dom";
import { Extension, type Range, type Editor as Tiptap } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { ReactRenderer } from "@tiptap/react";
import { exitSuggestion, Suggestion, type SuggestionProps } from "@tiptap/suggestion";
import { type ReactNode, type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";
import { cn } from "../lib/utils.ts";

export type MenuItem = {
  key: string;
  group?: string;
  label: string;
  icon: ReactNode;
  /** Quiet text at the row's right, e.g. "#". */
  hint?: string;
  /** Second line, muted, one line truncated. */
  detail?: string;
  run(editor: Tiptap, range: Range): void;
};

type Handle = { onKeyDown(event: KeyboardEvent): boolean };
type Props = SuggestionProps<MenuItem, MenuItem> & { empty: string; ref?: Ref<Handle> };

function Menu({ items: next, loading, command, empty, ref }: Props) {
  // While an answer is loading the plugin hands over no items: keep showing the last rows.
  const last = useRef(next);
  if (!loading) last.current = next;
  const items = last.current;
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => setActive(0), [items]);
  // void: newer engines make scrollIntoView return a Promise, which React would call as the cleanup.
  useEffect(() => void list.current?.querySelector("[data-active]")?.scrollIntoView({ block: "nearest" }), [active]);

  useImperativeHandle(ref, () => ({
    onKeyDown(event) {
      // The plugin closes the menu on Escape; a sheet around the editor listens on document and must not close too.
      if (event.key === "Escape") event.stopPropagation();
      if (!items.length) return false;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((i) => (i + step + items.length) % items.length);
        return true;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        const item = items[active];
        if (item) command(item);
        return true;
      }
      return false;
    },
  }));

  return (
    <div
      className="flex min-h-0 w-72 flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-lg/5"
      // Keep the caret in the editor while the menu is used with the mouse.
      onMouseDown={(e) => e.preventDefault()}
    >
      <div ref={list} role="listbox" className="min-h-0 flex-1 overflow-y-auto p-1">
        {items.map((item, i) => (
          <div key={item.key}>
            {item.group && item.group !== items[i - 1]?.group && (
              <div className={cn("px-2 pt-1.5 pb-1 font-medium text-muted-foreground text-xs", i > 0 && "mt-1 border-t pt-2.5")}>
                {item.group}
              </div>
            )}
            <div
              role="option"
              aria-selected={i === active}
              data-active={i === active || undefined}
              className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm data-active:bg-accent"
              onMouseMove={() => setActive(i)}
              onClick={() => command(item)}
            >
              <span className="flex shrink-0 text-muted-foreground [&_svg]:size-4.5">{item.icon}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{item.label}</span>
                {item.detail && <span className="block truncate text-muted-foreground text-xs">{item.detail}</span>}
              </span>
              {item.hint && <span className="shrink-0 text-muted-foreground/72 text-xs tracking-wide">{item.hint}</span>}
            </div>
          </div>
        ))}
        {!items.length && !loading && <div className="px-2 py-1.5 text-muted-foreground text-sm">{empty}</div>}
      </div>
    </div>
  );
}

/** Typing `char` opens the menu at the caret and filters as the user types; ↑↓ move, Enter picks, Esc closes. items may be async (the menu debounces and shows the previous rows meanwhile). */
export function menu(options: {
  name: string;
  char: string;
  placeholder: string;
  items(query: string, editor: Tiptap): MenuItem[] | Promise<MenuItem[]>;
  empty?: string;
  onExit?(): void;
}): Extension {
  const key = new PluginKey(options.name);
  // Only an async source is debounced, so a local list filters on every keystroke and the first query never waits.
  let async = false;
  // The query length that last had results.
  let hit = 0;

  return Extension.create({
    name: options.name,
    addProseMirrorPlugins() {
      return [
        Suggestion<MenuItem, MenuItem>({
          editor: this.editor,
          pluginKey: key,
          char: options.char,
          decorationClass: "notes-menu-trigger",
          decorationContent: options.placeholder,
          allowSpaces: true,
          // Opens only on a freshly typed trigger and ends on a space right after it, so leftover "@text" never reopens and "at @ 5" stays prose.
          allow: ({ state, range, isActive }) => {
            const query = state.doc.textBetween(range.from + options.char.length, range.to);
            return isActive ? !/^\s/.test(query) : !query;
          },
          floatingUi: {
            strategy: "fixed",
            middleware: [
              shift({ padding: 8 }),
              size({
                padding: 8,
                apply: ({ availableHeight, elements }) => {
                  // Never squeezed under 240px: the overflow that leaves makes the built-in flip put the menu above the caret instead.
                  elements.floating.style.maxHeight = `${Math.min(360, Math.max(availableHeight, 240))}px`;
                },
              }),
            ],
          },
          items: async ({ query, editor, signal }) => {
            if (async) await new Promise((resolve) => setTimeout(resolve, 150));
            if (signal.aborted) return [];
            const result = options.items(query, editor);
            async = result instanceof Promise;
            const items = await result;
            // Three characters typed past the last results end the query: the menu closes and the text stays as typed.
            if (items.length || !query) hit = query.length;
            else if (query.length - hit >= 3 && !signal.aborted) exitSuggestion(editor.view, key);
            return items;
          },
          command: ({ editor, range, props }) => props.run(editor, range),
          render: () => {
            let renderer: ReactRenderer<Handle, Props>;
            let unmount = () => {};
            return {
              onStart: (props) => {
                hit = 0;
                renderer = new ReactRenderer(Menu, {
                  editor: props.editor,
                  props: { ...props, empty: options.empty ?? "No results" },
                  className: "z-50 flex flex-col",
                });
                unmount = props.mount(renderer.element);
              },
              onUpdate: (props) => renderer.updateProps(props),
              onKeyDown: ({ event }) => renderer.ref?.onKeyDown(event) ?? false,
              onExit: () => {
                unmount();
                renderer.destroy();
                options.onExit?.();
              },
            };
          },
        }),
        // The placeholder only shows when nothing follows the trigger in its block, so it never runs into the text after the caret.
        new Plugin({
          props: {
            decorations(state) {
              const { active, range } = key.getState(state) ?? {};
              if (!active || range.to !== state.doc.resolve(range.to).end()) return null;
              return DecorationSet.create(state.doc, [Decoration.inline(range.from, range.to, { class: "notes-menu-last" })]);
            },
          },
        }),
      ];
    },
  });
}
