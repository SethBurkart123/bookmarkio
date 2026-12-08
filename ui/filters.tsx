import {
  ArchiveIcon,
  ArrowBigUpIcon,
  BookmarkIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  ClockIcon,
  DownloadIcon,
  GlobeIcon,
  HeartIcon,
  InboxIcon,
  LayersIcon,
  ListIcon,
  SparklesIcon,
  Repeat2Icon,
  ThumbsUpIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import type { Account, Api, Attachment, Facets } from "../src/contracts.ts";
import type { Filter } from "./feed.tsx";
import { AutoTagDialog } from "./autotag.tsx";
import { CollectionsGroup } from "./collections.tsx";
import { ShareMenu } from "./share.tsx";
import { TagMark } from "./tags.tsx";
import {
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "@/components/fluid/sidebar";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

const CLOSED = "bookmarkest.closed-platforms"; // also holds TAGS when the tag list is folded
const TAGS = "#tags";
const number = new Intl.NumberFormat();
const STATUSES = [["inbox", InboxIcon, "Inbox"], ["archive", ArchiveIcon, "Archive"]] as const;
// The platforms' own collection names; anything else is a list.
const COLLECTION_ICONS: Record<string, LucideIcon> = {
  bookmarks: BookmarkIcon,
  saved: BookmarkIcon,
  likes: HeartIcon,
  "liked videos": ThumbsUpIcon,
  upvoted: ArrowBigUpIcon,
  reposts: Repeat2Icon,
  "watch later": ClockIcon,
  downloaded: DownloadIcon,
};

/** What one sidebar row selects: a platform, a collection or a tag; the search and the filter chips combine several, and add
 * the rest: not in a platform or without a tag, part of an author's name, days posted or saved ("<from>..<to>"), a kind of media. */
export type Single = {
  plugin?: string; collection?: string; tag?: string; author?: string; not?: boolean; authorHas?: string; posted?: string; saved?: string; media?: Attachment["type"];
  customCollection?: string; status?: "inbox" | "archive";
};
/** The selection as one query: a bookmark must be in any of the scopes (a platform, or one of its collections), carry every tag,
 * and be in none of the scopes and carry none of the tags picked with not. */
export function combine(filters: Single[]): Filter & Omit<Api["GET /api/bookmarks"]["query"], "q" | "sort" | "dir" | "offset" | "limit"> {
  const all = <T,>(values: T[]) => {
    const unique = [...new Set(values)];
    return unique.length > 1 ? unique : unique[0];
  };
  const [not, is] = [filters.filter((f) => f.not), filters.filter((f) => !f.not)];
  const scopes = (list: Single[]) => all(list.flatMap((f) => (f.plugin ? [f.collection ? `${f.plugin}/${f.collection}` : f.plugin] : [])));
  const one = <K extends "author" | "authorHas" | "posted" | "saved" | "customCollection" | "status">(key: K) => filters.find((f) => f[key])?.[key]; // a post has one author and day, so a second would match nothing
  return {
    scope: scopes(is),
    notScope: scopes(not),
    tag: all(is.flatMap((f) => f.tag ?? [])),
    notTag: all(not.flatMap((f) => f.tag ?? [])),
    author: one("author"),
    authorHas: one("authorHas"),
    posted: one("posted"),
    saved: one("saved"),
    media: all(filters.flatMap((f) => f.media ?? [])),
    customCollection: one("customCollection"),
    status: one("status"),
  };
}
/** nav: rows after Inbox and Archive; children: a section shown between All posts and the platforms (the Notes tree). */
type FiltersProps = { facets: Facets; filter: Single; onFilter(filter: Single): void; accounts?: Account[]; plugins?: Plugin[]; nav?: ReactNode; children?: ReactNode };
type Plugin = { id: string; name: string; loginUrl?: string; site?: string };

/** A platform's collections, minus a lone one holding every post of the platform: it would only repeat the platform. */
export const collectionIcon = (name: string) => COLLECTION_ICONS[name.toLowerCase()] ?? ListIcon;

export const ownCollections = (p: Facets["plugins"][number]) => (p.collections.length === 1 && p.collections[0]!.count === p.count ? [] : p.collections);

export function Filters({ facets, filter, onFilter, accounts = [], plugins = [], nav, children }: FiltersProps) {
  const { setOpenMobile } = useSidebar();
  const [closed, setClosed] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(CLOSED) ?? "[]");
    } catch {
      return [];
    }
  });
  const [allTags, setAllTags] = useState(false);
  const [tagging, setTagging] = useState(false);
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
  const at = (f: Single) => Object.keys({ ...filter, ...f }).every((k) => filter[k as keyof Single] === f[k as keyof Single]);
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
            <SidebarMenuButton icon={LayersIcon} isActive={at({})} aria-pressed={at({})} onClick={() => pick({})}>
              <Choice name="All posts" count={total} />
            </SidebarMenuButton>
          </SidebarMenuItem>
          {STATUSES.map(([status, icon, name]) => (
            <SidebarMenuItem key={status}>
              <SidebarMenuButton icon={icon} isActive={at({ status })} aria-pressed={at({ status })} onClick={() => pick({ status })}>
                <Choice name={name} />
              </SidebarMenuButton>
            </SidebarMenuItem>
          ))}
          {nav}
        </SidebarMenu>
      </SidebarGroup>
      {children}
      <CollectionsGroup selected={at({ customCollection: filter.customCollection }) ? filter.customCollection : undefined} onPick={(id) => pick(id ? { customCollection: id } : {})} />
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
                  isActive={pressed}
                  aria-pressed={pressed}
                  aria-expanded={folds ? open : undefined}
                  onClick={() => pick({ plugin: p.id })}
                  // One Tab stop per row: the arrows open and close it, the chevron is for the pointer.
                  onKeyDown={(e) => {
                    if (!folds || e.key !== (open ? "ArrowLeft" : "ArrowRight")) return;
                    e.stopPropagation(); // the menu would also move focus to the next row
                    toggle(p.id);
                  }}
                >
                  {/* With collections, the chevron takes the icon's place while the row is hovered. */}
                  <span className={cn("grid size-4 shrink-0 place-items-center", folds && "group-has-[>button:hover]/menu-item:invisible pointer-coarse:invisible")}>{icon}</span>
                  <Choice name={p.name} count={p.count} />
                </SidebarMenuButton>
                {folds && (
                  <button
                    type="button"
                    className="absolute top-1 left-1 z-10 grid size-6 place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-hover hover:text-foreground hover:opacity-100 peer-hover/menu-button:opacity-100 pointer-coarse:opacity-100"
                    tabIndex={-1}
                    aria-hidden
                    onClick={() => toggle(p.id)}
                  >
                    <ChevronRightIcon className={cn("size-4 transition-transform", open && "rotate-90")} />
                  </button>
                )}
                {folds && (
                  <SidebarMenuSub open={open} className="gap-0">
                    {collections.map((c) => {
                      const pressed = at({ plugin: p.id, collection: c.name });
                      const Icon = collectionIcon(c.name);
                      return (
                        <ShareMenu key={c.name} target={{ kind: "source", plugin: p.id, collection: c.name }} name={c.name} count={c.count}>
                          <SidebarMenuSubItem>
                            <SidebarMenuSubButton
                              render={<button type="button" />}
                              className="h-8"
                              icon={Icon}
                              isActive={pressed}
                              aria-pressed={pressed}
                              onClick={() => pick({ plugin: p.id, collection: c.name })}
                            >
                              <Choice name={c.name} count={c.count} />
                            </SidebarMenuSubButton>
                          </SidebarMenuSubItem>
                        </ShareMenu>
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
        <SidebarGroup collapsible open={tagsOpen} onOpenChange={() => toggle(TAGS)}>
          <SidebarGroupLabel>Tags</SidebarGroupLabel>
          <SidebarGroupAction aria-label="Auto-tag untagged" title="Auto-tag untagged" onClick={() => setTagging(true)}>
            <SparklesIcon />
          </SidebarGroupAction>
          <SidebarMenu className="gap-0">
            {tags
              .filter((t, i) => allTags || i < 8 || t.name === tag)
              .map((t) => (
                <SidebarMenuItem key={t.name}>
                  <SidebarMenuButton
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
                <SidebarMenuButton icon={allTags ? ChevronUpIcon : ChevronDownIcon} onClick={() => setAllTags(!allTags)}>
                  {allTags ? "Show fewer" : `Show all ${number.format(tags.length)}`}
                </SidebarMenuButton>
              </SidebarMenuItem>
            )}
          </SidebarMenu>
        </SidebarGroup>
      )}
      <AutoTagDialog open={tagging} onOpenChange={setTagging} />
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

export function Choice({ name, count }: { name: string; count?: number }) {
  return (
    <>
      <span className="min-w-0 flex-1 truncate" title={name}>{name}</span>
      {count !== undefined && <span className="text-muted-foreground text-xs tabular-nums">{number.format(count)}</span>}
    </>
  );
}
