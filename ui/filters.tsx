import {
  ArrowBigUpIcon,
  BookmarkIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  ClockIcon,
  GlobeIcon,
  HeartIcon,
  LayersIcon,
  ListIcon,
  Repeat2Icon,
  ThumbsUpIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import type { Account, Facets } from "../src/contracts.ts";
import type { Filter } from "./feed.tsx";
import { TagMark } from "./tags.tsx";
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

const CLOSED = "bookmarkest.closed-platforms"; // also holds TAGS when the tag list is folded
const TAGS = "#tags";
const number = new Intl.NumberFormat();
/** Every sidebar row: medium weight, hover a half-strength tint so it never looks like the selected fill. */
export const ROW = "font-medium hover:bg-sidebar-accent/50 data-[active=true]:text-foreground";
// The platforms' own collection names; anything else is a list.
const COLLECTION_ICONS: Record<string, LucideIcon> = {
  bookmarks: BookmarkIcon,
  saved: BookmarkIcon,
  likes: HeartIcon,
  "liked videos": ThumbsUpIcon,
  upvoted: ArrowBigUpIcon,
  reposts: Repeat2Icon,
  "watch later": ClockIcon,
};

/** What one sidebar row selects: a platform, a collection or a tag. The search can combine several. */
export type Single = { plugin?: string; collection?: string; tag?: string; author?: string };
/** The selection as one query: a bookmark must be in any of the scopes (a platform, or one of its collections) and carry every tag. */
export function combine(filters: Single[]): Filter {
  const all = (values: string[]) => {
    const unique = [...new Set(values)];
    return unique.length > 1 ? unique : unique[0];
  };
  return {
    scope: all(filters.flatMap((f) => (f.plugin ? [f.collection ? `${f.plugin}/${f.collection}` : f.plugin] : []))),
    tag: all(filters.flatMap((f) => f.tag ?? [])),
    author: filters.find((f) => f.author)?.author, // a post has one author, so a second would match nothing
  };
}
/** children: a section shown between All posts and the platforms (the Notes tree). */
type FiltersProps = { facets: Facets; filter: Single; onFilter(filter: Single): void; accounts?: Account[]; plugins?: Plugin[]; children?: ReactNode };
type Plugin = { id: string; name: string; loginUrl?: string; site?: string };

/** A platform's collections, minus a lone one holding every post of the platform: it would only repeat the platform. */
export const collectionIcon = (name: string) => COLLECTION_ICONS[name.toLowerCase()] ?? ListIcon;

export const ownCollections = (p: Facets["plugins"][number]) => (p.collections.length === 1 && p.collections[0]!.count === p.count ? [] : p.collections);

export function Filters({ facets, filter, onFilter, accounts = [], plugins = [], children }: FiltersProps) {
  const { setOpenMobile } = useSidebar();
  const [closed, setClosed] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(CLOSED) ?? "[]");
    } catch {
      return [];
    }
  });
  const [allTags, setAllTags] = useState(false);
  const pick = (next: Single) => {
    onFilter(next);
    setOpenMobile(false);
  };
  const toggle = (id: string) => {
    const next = closed.includes(id) ? closed.filter((c) => c !== id) : [...closed, id];
    setClosed(next);
    try {
      localStorage.setItem(CLOSED, JSON.stringify(next));
    } catch {}
  };
  const { tag } = filter;
  // A row is one place to go: it shows as selected only when it is the whole selection (search can combine more).
  const at = (f: Single) => filter.plugin === f.plugin && filter.collection === f.collection && filter.tag === f.tag && filter.author === f.author;
  const tagsOpen = !closed.includes(TAGS);
  const total = facets.plugins.reduce((sum, p) => sum + p.count, 0);
  // Tags without posts live in the tag picker only; a selected one stays listed, so it can still be unselected.
  const listed = facets.tags.filter((t) => t.count);
  const tags = tag && !listed.some((t) => t.name === tag) ? [...listed, { name: tag, count: 0 }] : listed;
  return (
    <>
      <SidebarGroup>
        <SidebarMenu className="gap-0">
          <SidebarMenuItem>
            <SidebarMenuButton className={ROW} isActive={at({})} aria-pressed={at({})} onClick={() => pick({})}>
              <LayersIcon className="text-muted-foreground" />
              <Choice name="All posts" count={total} />
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroup>
      {children}
      <SidebarGroup>
        <SidebarMenu className="gap-0">
          {facets.plugins.map((p) => {
            const pressed = at({ plugin: p.id });
            const collections = ownCollections(p);
            const folds = collections.length > 0;
            const open = folds && !closed.includes(p.id);
            const mine = accounts.filter((a) => a.plugin === p.id);
            const icon = mine.some((a) => a.status === "syncing") ? (
              <Spinner className="size-4 text-muted-foreground" aria-label="Syncing" />
            ) : mine.some((a) => a.status === "paused" || a.status === "needs_auth") ? (
              <TriangleAlertIcon className="size-4 text-warning-foreground" role="img" aria-label="Needs attention" />
            ) : (
              <PlatformIcon plugin={plugins.find((x) => x.id === p.id) ?? p} />
            );
            return (
              <SidebarMenuItem key={p.id}>
                <SidebarMenuButton
                  className={cn(ROW, "group/row group-has-data-[sidebar=menu-action]/menu-item:pe-2")}
                  isActive={pressed}
                  aria-pressed={pressed}
                  aria-expanded={folds ? open : undefined}
                  onClick={() => pick({ plugin: p.id })}
                  // One Tab stop per row: the arrows open and close it, the chevron is for the pointer.
                  onKeyDown={(e) => folds && (e.key === (open ? "ArrowLeft" : "ArrowRight")) && toggle(p.id)}
                >
                  {/* With collections, the chevron takes the icon's place while the row is hovered. */}
                  <span className={cn("grid size-4 shrink-0 place-items-center", folds && "group-hover/row:invisible pointer-coarse:invisible")}>{icon}</span>
                  <Choice name={p.name} count={p.count} />
                </SidebarMenuButton>
                {folds && (
                  <SidebarMenuAction
                    className="right-auto left-1.5 opacity-0 hover:opacity-100 focus-visible:opacity-100 peer-hover/menu-button:opacity-100 pointer-coarse:opacity-100"
                    tabIndex={-1}
                    aria-hidden
                    onClick={() => toggle(p.id)}
                  >
                    <ChevronRightIcon className={cn(open && "rotate-90")} />
                  </SidebarMenuAction>
                )}
                {open && (
                  <SidebarMenuSub className="me-0 gap-0 pe-0">
                    {collections.map((c) => {
                      const pressed = at({ plugin: p.id, collection: c.name });
                      const Icon = collectionIcon(c.name);
                      return (
                        <SidebarMenuSubItem key={c.name}>
                          <SidebarMenuSubButton
                            render={<button type="button" />}
                            className={cn(ROW, "w-full text-start font-medium sm:h-8 [&>svg]:text-muted-foreground")}
                            isActive={pressed}
                            aria-pressed={pressed}
                            onClick={() => pick({ plugin: p.id, collection: c.name })}
                          >
                            <Icon />
                            <Choice name={c.name} count={c.count} />
                          </SidebarMenuSubButton>
                        </SidebarMenuSubItem>
                      );
                    })}
                  </SidebarMenuSub>
                )}
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      </SidebarGroup>
      {tags.length > 0 && (
        <SidebarGroup>
          <SidebarGroupLabel
            render={<button type="button" aria-expanded={tagsOpen} onClick={() => toggle(TAGS)} />}
            className="w-fit gap-1 text-muted-foreground hover:text-foreground"
          >
            Tags
            <ChevronDownIcon className={cn("size-3", !tagsOpen && "-rotate-90")} />
          </SidebarGroupLabel>
          {tagsOpen && <SidebarMenu className="gap-0">
            {tags
              .filter((t, i) => allTags || i < 8 || t.name === tag)
              .map((t) => (
                <SidebarMenuItem key={t.name}>
                  <SidebarMenuButton
                    className={ROW}
                    isActive={at({ tag: t.name })}
                    aria-pressed={at({ tag: t.name })}
                    onClick={() => pick({ tag: t.name })}
                  >
                    <span className="grid size-4 place-items-center">
                      <TagMark {...t} />
                    </span>
                    <Choice name={t.name} count={t.count} />
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            {tags.length > 8 && (
              <SidebarMenuItem>
                <SidebarMenuButton className={cn(ROW, "text-muted-foreground")} onClick={() => setAllTags(!allTags)}>
                  {allTags ? <ChevronUpIcon /> : <ChevronDownIcon />}
                  {allTags ? "Show fewer" : `Show all ${number.format(tags.length)}`}
                </SidebarMenuButton>
              </SidebarMenuItem>
            )}
          </SidebarMenu>}
        </SidebarGroup>
      )}
    </>
  );
}

/** The platform's favicon, from its login page or else its home page; undefined for the plain web. */
export function faviconOf(plugin: Plugin) {
  const page = plugin.loginUrl ?? plugin.site;
  if (!page) return;
  // A login page on another host (YouTube's is accounts.google.com) names the site it returns to in a query value.
  const url = new URL(page);
  return `${new URL([...url.searchParams.values()].find((v) => /^https?:\/\//.test(v)) ?? url).origin}/favicon.ico`;
}

/** The platform's favicon with its initial behind it for when that fails to load; a globe for the plain web. */
export function PlatformIcon({ plugin, className }: { plugin: Plugin; className?: string }) {
  const favicon = faviconOf(plugin);
  if (!favicon) return <GlobeIcon className={cn("size-4 shrink-0 text-muted-foreground", className)} />;
  return (
    <span aria-hidden className={cn("relative grid size-4 shrink-0 place-items-center rounded-sm bg-muted font-medium text-[10px] text-muted-foreground uppercase", className)}>
      {plugin.name[0]}
      <img src={favicon} alt="" className="absolute inset-0 size-full rounded-sm" onError={(e) => e.currentTarget.remove()} />
    </span>
  );
}

function Choice({ name, count }: { name: string; count: number }) {
  return (
    <>
      <span className="min-w-0 flex-1 truncate" title={name}>{name}</span>
      <span className="text-muted-foreground text-xs tabular-nums">{number.format(count)}</span>
    </>
  );
}
