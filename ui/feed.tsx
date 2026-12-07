import { InboxIcon, SearchIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Account, Api, Facets, RenderedBookmark } from "../src/contracts.ts";
import { api } from "./api.ts";
import { PageHeader } from "./controls.tsx";
import { BookmarkMeta, Detail } from "./detail.tsx";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";

const PAGE = 50;
// Clicks on these inside a card do their own thing instead of opening the detail view.
const INTERACTIVE = "a, button, details, video, audio, input, textarea, select, label";

/** One plugin or collection, plus one tag. */
export type Filter = { plugin?: string; collection?: string; tag?: string };
type Query = Omit<Api["GET /api/bookmarks"]["query"], "offset" | "limit">;
type Props = {
  plugins: { id: string; name: string }[];
  accounts: Account[];
  filter: Filter;
  onFilter(filter: Filter): void;
  tags: Facets["tags"];
  refresh: number;
  onConnect(): void;
};

export function Feed({ plugins, accounts, filter, onFilter, tags, refresh, onConnect }: Props) {
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string>();
  const opener = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQ(input.trim()), 200);
    return () => clearTimeout(timer);
  }, [input]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      e.preventDefault();
      search.current?.focus();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  if (accounts.length === 0)
    return (
      <>
        <PageHeader>
          <h1 className="font-semibold">Feed</h1>
        </PageHeader>
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <InboxIcon />
            </EmptyMedia>
            <EmptyTitle>No accounts yet</EmptyTitle>
            <EmptyDescription>Connect a platform and your saved posts show up here.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={onConnect}>Go to Accounts</Button>
          </EmptyContent>
        </Empty>
      </>
    );

  const names = Object.fromEntries(plugins.map((p) => [p.id, p.name]));
  const query: Query = { q, ...filter };
  const close = () => {
    setOpen(undefined);
    opener.current?.focus();
  };
  return (
    <>
      <PageHeader>
        <InputGroup className="mx-auto max-w-2xl">
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            ref={search}
            type="search"
            placeholder="Search bookmarks"
            aria-label="Search bookmarks"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
          <InputGroupAddon align="inline-end">
            <kbd className="rounded border px-1.5 font-sans text-muted-foreground text-xs">/</kbd>
          </InputGroupAddon>
        </InputGroup>
      </PageHeader>
      <div className="flex flex-1 justify-center gap-6 px-4 py-6">
        <div className="w-full min-w-0 max-w-2xl">
          {/* A new key per filter starts a fresh list instead of merging pages from two queries. */}
          <Timeline
            key={JSON.stringify(query)}
            query={query}
            refresh={refresh}
            names={names}
            selected={open}
            onTag={(tag) => onFilter({ ...filter, tag })}
            onOpen={(id, card) => {
              opener.current = card;
              setOpen(id);
            }}
          />
        </div>
        {open && <Detail key={open} id={open} refresh={refresh} names={names} tags={tags} onClose={close} />}
      </div>
    </>
  );
}

export function Filters({ facets, filter, onFilter }: { facets: Facets; filter: Filter; onFilter(filter: Filter): void }) {
  const { setOpenMobile } = useSidebar();
  const pick = (next: Filter) => {
    onFilter(next);
    setOpenMobile(false);
  };
  const { tag } = filter;
  const total = facets.plugins.reduce((sum, p) => sum + p.count, 0);
  // Keep a selected tag listed after its last bookmark loses it, so it can still be unselected.
  const tags = tag && !facets.tags.some((t) => t.name === tag) ? [...facets.tags, { name: tag, count: 0 }] : facets.tags;
  return (
    <>
      <SidebarGroup>
        <SidebarGroupLabel>Sources</SidebarGroupLabel>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton isActive={!filter.plugin} aria-pressed={!filter.plugin} onClick={() => pick({ tag })}>
              <Choice name="All" count={total} />
            </SidebarMenuButton>
          </SidebarMenuItem>
          {facets.plugins.map((p) => {
            const pressed = filter.plugin === p.id && !filter.collection;
            return (
              <SidebarMenuItem key={p.id}>
                <SidebarMenuButton isActive={pressed} aria-pressed={pressed} onClick={() => pick({ plugin: p.id, tag })}>
                  <Choice name={p.name} count={p.count} />
                </SidebarMenuButton>
                <SidebarMenuSub className="me-0 pe-0">
                  {p.collections.map((c) => {
                    const pressed = filter.plugin === p.id && filter.collection === c.name;
                    return (
                      <SidebarMenuSubItem key={c.name}>
                        <SidebarMenuSubButton
                          render={<button type="button" />}
                          className="w-full text-start"
                          isActive={pressed}
                          aria-pressed={pressed}
                          onClick={() => pick({ plugin: p.id, collection: c.name, tag })}
                        >
                          <Choice name={c.name} count={c.count} />
                        </SidebarMenuSubButton>
                      </SidebarMenuSubItem>
                    );
                  })}
                </SidebarMenuSub>
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      </SidebarGroup>
      {tags.length > 0 && (
        <SidebarGroup>
          <SidebarGroupLabel>Tags</SidebarGroupLabel>
          <SidebarMenu>
            {tags.map((t) => (
              <SidebarMenuItem key={t.name}>
                <SidebarMenuButton
                  size="sm"
                  isActive={tag === t.name}
                  aria-pressed={tag === t.name}
                  onClick={() => pick({ ...filter, tag: tag === t.name ? undefined : t.name })}
                >
                  <Choice name={`#${t.name}`} count={t.count} />
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </SidebarGroup>
      )}
    </>
  );
}

function Choice({ name, count }: { name: string; count: number }) {
  return (
    <>
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <span className="text-xs tabular-nums opacity-64">{count}</span>
    </>
  );
}

type TimelineProps = {
  query: Query;
  refresh: number;
  names: Record<string, string>;
  selected?: string;
  onTag(tag: string): void;
  onOpen(id: string, card: HTMLElement): void;
};

function Timeline({ query, refresh, names, selected, onTag, onOpen }: TimelineProps) {
  const [items, setItems] = useState<RenderedBookmark[]>();
  const [done, setDone] = useState(false);
  const end = useRef<HTMLDivElement>(null);

  async function load(offset: number, limit: number) {
    const page = await api("GET /api/bookmarks", { query: { ...query, offset, limit } });
    setItems((prev) => {
      if (!offset || !prev) return page;
      const seen = new Set(prev.map((b) => b.id));
      return [...prev, ...page.filter((b) => !seen.has(b.id))];
    });
    setDone(page.length < limit);
  }

  // On mount and on every bookmark change: reload everything already shown, so updates and removals appear in place.
  useEffect(() => void load(0, Math.max(PAGE, items?.length ?? 0)), [refresh]);

  useEffect(() => {
    if (!items || done) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        observer.disconnect();
        void load(items.length, PAGE);
      },
      { rootMargin: "800px" },
    );
    observer.observe(end.current!);
    return () => observer.disconnect();
  }, [items, done]);

  if (!items)
    return (
      <div className="grid gap-3" aria-busy="true" aria-label="Loading bookmarks">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-32 rounded-2xl" />
        ))}
      </div>
    );
  if (items.length === 0) {
    const filtered = Object.values(query).some(Boolean);
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">{filtered ? <SearchIcon /> : <InboxIcon />}</EmptyMedia>
          <EmptyTitle>{filtered ? "No bookmarks match" : "Nothing saved yet"}</EmptyTitle>
          <EmptyDescription>{filtered ? "Try another search or filter." : "Bookmarks appear here as accounts sync."}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <>
      <ol className="grid gap-3">
        {items.map((b) => (
          <li key={b.id}>
            <Card
              render={<article />}
              tabIndex={0}
              aria-current={b.id === selected || undefined}
              className="cursor-pointer gap-3 p-4 outline-none transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring aria-current:border-ring"
              onClick={(e) => {
                // A drag that selected text is not a click on the card.
                if ((e.target as Element).closest(INTERACTIVE) || getSelection()?.toString()) return;
                onOpen(b.id, e.currentTarget);
              }}
              onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && onOpen(b.id, e.currentTarget)}
            >
              <div className="plugin-body text-[0.9375rem] [&_img]:max-h-96 [&_img]:w-auto" dangerouslySetInnerHTML={{ __html: b.html }} />
              {b.tags.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {b.tags.map((t) => (
                    <Badge key={t} variant="outline" render={<button type="button" />} onClick={() => onTag(t)}>
                      #{t}
                    </Badge>
                  ))}
                </div>
              )}
              <BookmarkMeta b={b} plugin={names[b.plugin] ?? b.plugin} />
            </Card>
          </li>
        ))}
      </ol>
      <div ref={end} />
    </>
  );
}
