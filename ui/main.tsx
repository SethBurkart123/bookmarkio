import { CSPProvider } from "@base-ui/react/csp-provider";
import { PlusIcon, SettingsIcon, TriangleAlertIcon, WifiOffIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import type { Api, AppEvent, Facets } from "../src/contracts.ts";
import { Add } from "./add.tsx";
import { api } from "./api.ts";
import { Feed, type Filter } from "./feed.tsx";
import { combine, Filters, ROW, type Single } from "./filters.tsx";
import { PageView } from "./notes/page.tsx";
import { NotesTree } from "./notes/tree.tsx";
import { Settings } from "./settings.tsx";
import { Syncing } from "./syncing.tsx";
import { TopBar, type View } from "./topbar.tsx";
import { Button } from "@/components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  useSidebar,
} from "@/components/ui/sidebar";
import { ToastProvider, toastManager } from "@/components/ui/toast";

const VIEW = "bookmarkest.view";

function App() {
  const [plugins, setPlugins] = useState<Api["GET /api/plugins"]["out"]>([]);
  const [accounts, setAccounts] = useState<Api["GET /api/accounts"]["out"]>();
  const [facets, setFacets] = useState<Facets>();
  // The selection, in the order it was made: one sidebar row, or what the search combined.
  const [filters, setFilters] = useState<Single[]>([]);
  const filter = useMemo(() => combine(filters), [filters]);
  const [bookmarksChanged, setBookmarksChanged] = useState(0);
  const [online, setOnline] = useState(true);
  // null while closed; otherwise the section Settings opens on ("" for its default).
  const [settings, setSettings] = useState<string | null>(null);
  const [view, setView] = useState<View>(() => {
    try {
      const saved = localStorage.getItem(VIEW);
      return saved === "table" || saved === "grid" ? saved : "feed";
    } catch {
      return "feed";
    }
  });
  const [adding, setAdding] = useState(false);
  const [page, setPage] = useState<string>();
  const research = useRef<string>(undefined); // a search typed while a page was open, for the Feed once it is back
  const { setOpenMobile } = useSidebar();
  const pickFilters = (next: Single[]) => {
    setFilters(next);
    setPage(undefined);
  };
  // A sidebar row replaces the whole selection.
  const pickFilter = (next: Single) => pickFilters(Object.values(next).some(Boolean) ? [next] : []);
  // The timeline asks for everything ({}) or adds the tag clicked on a post ({ ...filter, tag }).
  const fromFeed = (next: Filter) => setFilters(typeof next.tag === "string" ? [...filters.filter((f) => f.tag !== next.tag), { tag: next.tag }] : []);

  useEffect(() => {
    const onPage = (e: Event) => {
      setPage((e as CustomEvent<string | undefined>).detail);
      setOpenMobile(false);
    };
    const onCreator = (e: Event) => pickFilter((e as CustomEvent<Single>).detail);
    addEventListener("bookmarkest:open-page", onPage);
    addEventListener("bookmarkest:creator", onCreator);
    return () => {
      removeEventListener("bookmarkest:open-page", onPage);
      removeEventListener("bookmarkest:creator", onCreator);
    };
  }, []);
  // Searching leaves the page for the library; the Feed mounts first (child effects run before this one), then hears it again.
  useEffect(() => {
    if (!page) {
      if (research.current !== undefined) dispatchEvent(new CustomEvent("bookmarkest:search", { detail: research.current }));
      research.current = undefined;
      return;
    }
    const onSearch = (e: Event) => {
      const q = (e as CustomEvent<string>).detail;
      if (!q.trim()) return;
      research.current = q;
      setPage(undefined);
    };
    addEventListener("bookmarkest:search", onSearch);
    return () => removeEventListener("bookmarkest:search", onSearch);
  }, [page]);

  function apply(e: AppEvent) {
    if (e.type === "account") {
      const a = e.account;
      setAccounts((list = []) => (list.some((x) => x.id === a.id) ? list.map((x) => (x.id === a.id ? { ...a, count: x.count } : x)) : [...list, { ...a, count: 0 }]));
    } else if (e.type === "account.deleted") {
      setAccounts((list = []) => list.filter((x) => x.id !== e.id));
      setBookmarksChanged((n) => n + 1);
    } else if (e.type === "search") dispatchEvent(new CustomEvent("bookmarkest:engines", { detail: e.search })); // for the Search settings pane
  }

  const openSettings = (section = "") => {
    setSettings(section);
    setOpenMobile(false);
  };

  const loadFacets = () => api("GET /api/facets").then(setFacets);
  useEffect(() => {
    loadFacets();
    if (bookmarksChanged) api("GET /api/accounts").then(setAccounts); // their saved counts moved
  }, [bookmarksChanged]);
  const pickView = (next: View) => {
    setView(next);
    try {
      localStorage.setItem(VIEW, next);
    } catch {}
  };

  useEffect(() => {
    const loadAccounts = () => api("GET /api/accounts").then(setAccounts);
    // On focus too, so a platform an agent added shows up without a reload.
    const loadPlugins = () => api("GET /api/plugins").then(setPlugins);
    loadPlugins();
    loadAccounts();

    const events = new EventSource("/api/events");
    let refresh: ReturnType<typeof setTimeout> | undefined;
    events.onopen = () => {
      setOnline(true);
      loadAccounts(); // catches up on anything missed while disconnected
    };
    events.onerror = () => setOnline(false);
    events.onmessage = (m) => {
      const e: AppEvent = JSON.parse(m.data);
      // Throttled, not debounced: a long sync emits steadily and the feed should still move.
      if (e.type !== "bookmark") return apply(e);
      refresh ??= setTimeout(() => {
        refresh = undefined;
        setBookmarksChanged((n) => n + 1);
      }, 1000);
    };

    // Every failed action lands here, so no call site needs its own error UI.
    const onRejection = ({ reason }: PromiseRejectionEvent) => {
      // fetch rejects with a TypeError whose text differs per engine ("Load failed", "Failed to fetch").
      const unreachable = reason instanceof TypeError && /load failed|fetch/i.test(reason.message);
      toastManager.add({ type: "error", title: unreachable ? "Can't reach the server." : reason instanceof Error ? reason.message : String(reason) });
    };
    // Asked for by views that cannot reach this state: the empty library's "Connect", a tag's new colour.
    const onSettings = () => openSettings();
    addEventListener("unhandledrejection", onRejection);
    addEventListener("focus", loadPlugins);
    addEventListener("bookmarkest:settings", onSettings);
    addEventListener("bookmarkest:tags", loadFacets);
    return () => {
      events.close();
      clearTimeout(refresh);
      removeEventListener("unhandledrejection", onRejection);
      removeEventListener("focus", loadPlugins);
      removeEventListener("bookmarkest:settings", onSettings);
      removeEventListener("bookmarkest:tags", loadFacets);
    };
  }, []);

  const stuck = accounts?.find((a) => a.status === "paused" || a.status === "needs_auth");
  return (
    <>
      {/* Served by the API, not bundled; React 19 hoists it into <head>. */}
      <link rel="stylesheet" href="/plugins.css" precedence="plugins" />
      <Add open={adding} onOpenChange={setAdding} />
      {accounts && <Settings open={settings !== null} onOpenChange={() => setSettings(null)} accounts={accounts} plugins={plugins} apply={apply} section={settings || undefined} />}
      <Sidebar variant="inset">
        {/* In the desktop window the strip above the button is the title bar: it drags and clears the traffic lights. */}
        <SidebarHeader data-drag-region className="in-data-desktop:pt-10">
          <Button className="w-full justify-start" onClick={() => setAdding(true)}>
            <PlusIcon />
            Add link
            <kbd className="ms-auto font-sans text-xs opacity-64">A</kbd>
          </Button>
        </SidebarHeader>
        <SidebarContent>
          {/* While a page is open, or the search combined several, no library row is the selection. */}
          {facets && <Filters facets={facets} accounts={accounts} plugins={plugins} filter={page || filters.length > 1 ? { plugin: "" } : (filters[0] ?? {})} onFilter={pickFilter} />}
        </SidebarContent>
        <NotesTree selected={page} />
        <SidebarFooter>
          <Syncing accounts={accounts} plugins={plugins} onOpen={openSettings} />
          <SidebarMenu>
            {!online && (
              <SidebarMenuItem className="flex h-8 items-center gap-2 px-2 text-sm text-warning-foreground" role="status">
                <WifiOffIcon className="size-4" />
                Offline
              </SidebarMenuItem>
            )}
            <SidebarMenuItem>
              <SidebarMenuButton className={ROW} onClick={() => openSettings(stuck?.plugin)}>
                <SettingsIcon className="text-muted-foreground" />
                Settings
                {stuck && <TriangleAlertIcon className="ms-auto text-warning-foreground" aria-label="Needs attention" role="img" />}
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
      </Sidebar>
      {/* The content is one inset panel on the darker window, like a sheet of paper on a desk. */}
      <SidebarInset className="h-svh min-w-0 overflow-hidden md:h-[calc(100svh-1rem)] md:border">
        <TopBar
          facets={facets}
          accounts={accounts ?? []}
          plugins={plugins}
          filters={filters}
          onFilters={pickFilters}
          onAdd={() => setAdding(true)}
          onSettings={openSettings}
          view={view}
          onView={pickView}
        />
        <div className="min-h-0 flex-1">
          {page ? (
            <PageView id={page} plugins={plugins} tags={facets?.tags ?? []} refresh={bookmarksChanged} />
          ) : accounts && (
            <Feed plugins={plugins} accounts={accounts} filter={filter} onFilter={fromFeed} tags={facets?.tags ?? []} refresh={bookmarksChanged} view={view} />
          )}
        </div>
      </SidebarInset>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  // Base UI would inject a <style> tag, which the CSP blocks; index.css ships that rule instead.
  <CSPProvider disableStyleElements>
    <ToastProvider>
      <SidebarProvider style={{ "--sidebar-width": "15rem" } as CSSProperties}>
        <App />
      </SidebarProvider>
    </ToastProvider>
  </CSPProvider>,
);
