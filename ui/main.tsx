import { CSPProvider } from "@base-ui/react/csp-provider";
import { SettingsIcon, TriangleAlertIcon, WifiOffIcon } from "lucide-react";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import type { Api, AppEvent, Facets } from "../src/contracts.ts";
import { Add } from "./add.tsx";
import { Auth } from "./auth.tsx";
import { api, totals } from "./api.ts";
import { BrandLockup } from "./brand.tsx";
import { Feed, type Filter } from "./feed.tsx";
import { MediaViewer } from "./media.tsx";
import { FilterBar, useFilterBar } from "./filterbar.tsx";
import { combine, Filters, type Single } from "./filters.tsx";
import { AddMenu } from "./notes/add.tsx";
import { Breadcrumb, Browse, Create } from "./notes/browse.tsx";
import { Graph } from "./notes/graph.tsx";
import { Held } from "./notes/held.tsx";
import { PageView, SharedPageView } from "./notes/page.tsx";
import { ShareButton } from "./sharing/share-panel.tsx";
import { created, NEW, usePages } from "./notes/pages.ts";
import { Pane } from "./notes/pane.tsx";
import { NotesTree } from "./notes/tree.tsx";
import { Settings } from "./settings.tsx";
import { useAction } from "./shortcuts.ts";
import { Syncing } from "./syncing.tsx";
import { useDeviceSync } from "./devices.tsx";
import { Palette } from "./palette.tsx";
import { TopBar } from "./topbar.tsx";
import { firstRun, Welcome } from "./welcome.tsx";
import { runtime } from "./runtime.ts";
import { leave, navigate, shared, useNav } from "./url.ts";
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
} from "@/components/fluid/sidebar";
import { ToastProvider, toastManager } from "@/components/ui/toast";
import { FluidProvider } from "@/lib/fluid-provider";

const STATUS = { inbox: "Inbox", archive: "Archive" };

function App() {
  const [plugins, setPlugins] = useState<Api["GET /api/plugins"]["out"]>([]);
  const [accounts, setAccounts] = useState<Api["GET /api/accounts"]["out"]>();
  const [facets, setFacets] = useState<Facets>();
  const [archived, setArchived] = useState(0); // Inbox and Archive appear once something is archived
  // The selection (in the order it was made: one sidebar row, or what the search combined), the open page and Settings section live in the address.
  const nav = useNav();
  const { filters, page, settings } = nav;
  const filter = useMemo(() => combine(filters), [filters]);
  const bar = useFilterBar(facets);
  const [bookmarksChanged, setBookmarksChanged] = useState(0);
  const [tagsChanged, setTagsChanged] = useState(0); // a renamed or deleted tag is on posts the feed already shows, which a refresh keeps as they are
  const [online, setOnline] = useState(true);
  const view = nav.view ?? "feed";
  const pages = usePages();
  // The open page value is a page, or a folder or "notes" to browse, or "graph", which marks the page open before it.
  const browsing = page === "notes" || pages?.find((p) => p.id === page)?.kind === "folder";
  const [before, setBefore] = useState<string>();
  if (page && page !== "graph" && !browsing && pages && page !== before) setBefore(page);
  const label = (f: Single) => f.collection ?? f.tag ?? f.author ?? (f.status && STATUS[f.status]) ?? plugins.find((p) => p.id === f.plugin)?.name;
  const name = page ? pages?.find((p) => p.id === page)?.title : filters.map(label).filter(Boolean).join(", ");
  useEffect(() => void (document.title = name || "Bookmarkio"), [name]);
  const [adding, setAdding] = useState(!!shared);
  const [from, setFrom] = useState({ url: shared, n: 0 }); // a link the palette passes on starts a fresh dialog
  const { setOpenMobile, toggleSidebar } = useSidebar();
  // A new selection starts over: the page and the open post close.
  const pickFilters = (next: Single[]) => navigate({ filters: next, page: undefined, post: undefined });
  // A sidebar row replaces the whole selection.
  const pickFilter = (next: Single) => pickFilters(Object.values(next).some(Boolean) ? [next] : []);
  // The timeline asks for everything ({}) or adds the tag clicked on a post ({ ...filter, tag }).
  const fromFeed = (next: Filter) => pickFilters(typeof next.tag === "string" ? [...filters.filter((f) => f.tag !== next.tag), { tag: next.tag }] : []);

  useEffect(() => {
    const onPage = (e: Event) => {
      const id = (e as CustomEvent<string | undefined>).detail;
      navigate({ page: id }, id ? "push" : "replace"); // no id: the page is gone, so Back should not return to it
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
  // A new search closes the open post; one made on a page leaves it for the library, while an empty field there is no search.
  useEffect(() => {
    const onSearch = (e: Event) => {
      const q = (e as CustomEvent<string>).detail.trim();
      if (page ? q : q !== nav.q) navigate({ q, page: undefined, post: undefined }, page ? "push" : "replace");
    };
    addEventListener("bookmarkest:search", onSearch);
    return () => removeEventListener("bookmarkest:search", onSearch);
  }, [page, nav.q]);

  function apply(e: AppEvent) {
    if (e.type === "account") {
      const a = e.account;
      setAccounts((list = []) => (list.some((x) => x.id === a.id) ? list.map((x) => (x.id === a.id ? { ...a, count: x.count } : x)) : [...list, { ...a, count: 0 }]));
    } else if (e.type === "account.deleted") {
      setAccounts((list = []) => list.filter((x) => x.id !== e.id));
      setBookmarksChanged((n) => n + 1);
    } else if (e.type === "search") dispatchEvent(new CustomEvent("bookmarkest:engines", { detail: e.search })); // for the Search settings pane
    else if (e.type === "tags") (loadFacets(), setTagsChanged((n) => n + 1));
  }

  const openSettings = (section = "") => {
    navigate({ settings: section });
    setOpenMobile(false);
  };

  const views = ["feed", "table", "grid"] as const;
  useAction("settings", () => openSettings());
  useAction("keys", () => openSettings("keyboard"));
  useAction("sidebar", toggleSidebar);
  useAction("view", !page || browsing ? () => navigate({ view: views[(views.indexOf(view) + 1) % views.length] }) : undefined);

  const loadFacets = () => {
    void api("GET /api/facets").then(setFacets);
    void api("GET /api/bookmarks", { query: { status: "archive", limit: 1 } }).then((r) => setArchived(totals.get(r) ?? 0));
  };
  useEffect(() => {
    loadFacets();
    if (bookmarksChanged) api("GET /api/accounts").then(setAccounts); // their saved counts moved
  }, [bookmarksChanged]);

  useEffect(() => {
    const loadAccounts = () => api("GET /api/accounts").then(setAccounts);
    // On focus too, so a platform an agent added shows up without a reload.
    const loadPlugins = () => api("GET /api/plugins").then(setPlugins);
    loadPlugins();
    loadAccounts();

    const events = new EventSource("/api/events");
    let refresh: ReturnType<typeof setTimeout> | undefined;
    let nextRefresh = 0;
    let connected = false;
    events.onopen = () => {
      setOnline(true);
      if (connected) setBookmarksChanged(n => n + 1);
      connected = true;
    };
    events.onerror = () => setOnline(false);
    events.onmessage = (m) => {
      const e: AppEvent = JSON.parse(m.data);
      if (e.type === "plugins") { loadPlugins(); loadFacets(); return; }
      // Throttled, not debounced: a long sync emits steadily and the feed should still move.
      if (e.type !== "bookmark") return apply(e);
      refresh ??= setTimeout(() => {
        refresh = undefined;
        nextRefresh = Date.now() + 1000;
        setBookmarksChanged((n) => n + 1);
      }, Math.max(0, nextRefresh - Date.now()));
    };

    // Every failed action lands here, so no call site needs its own error UI.
    const onRejection = ({ reason }: PromiseRejectionEvent) => {
      if (runtime.hosted && reason?.status === 401) return location.reload(); // signed out elsewhere: back to sign-in
      // fetch rejects with a TypeError whose text differs per engine ("Load failed", "Failed to fetch").
      const unreachable = reason instanceof TypeError && /load failed|fetch/i.test(reason.message);
      toastManager.add({ type: "error", title: unreachable ? "Can't reach the server." : reason instanceof Error ? reason.message : String(reason) });
    };
    // Asked for by views that cannot reach this state: the empty library's "Connect", a tag's new colour.
    const onSettings = (e: Event) => openSettings((e as CustomEvent<string | undefined>).detail);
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

  const device = useDeviceSync().sync?.progress;
  const stuck = accounts?.find((a) => a.status === "paused" || a.status === "needs_auth");
  return (
    <>
      {/* Served by the API, not bundled; React 19 hoists it into <head>. */}
      <link rel="stylesheet" href="/plugins.css" precedence="plugins" />
      <Add key={from.n} open={adding} onOpenChange={setAdding} initial={from.url} onSaved={(bookmark) => {
        navigate({ page: undefined, settings: undefined, q: "", filters: filters.length ? [{ plugin: bookmark.plugin }] : [], post: bookmark.id });
        setBookmarksChanged(n => n + 1);
      }} />
      <MediaViewer />
      <Palette facets={facets} accounts={accounts ?? []} plugins={plugins} onAdd={(url) => (url && setFrom((f) => ({ url, n: f.n + 1 })), setAdding(true))} onFilters={pickFilters} onSettings={openSettings} />
      {accounts && <Settings open={settings !== undefined} onOpenChange={() => leave({ settings: undefined })} accounts={accounts} plugins={plugins} apply={apply} section={settings || undefined} />}
      <Sidebar variant="inset" rail={false}>
        {/* In the desktop window the strip above the button is the title bar: it drags and clears the traffic lights. */}
        <SidebarHeader data-drag-region className="in-data-desktop:pt-10">
          {/* The lockup's box carries 3 px above the capitals, so it starts a little high to put the B's top on the content edge. */}
          <div className="-mt-[3px] flex h-6 items-center px-2">
            <BrandLockup className="h-6 w-auto" />
          </div>
          <AddMenu onLink={() => setAdding(true)} />
        </SidebarHeader>
        <SidebarContent>
          {/* While notes are open, or the search combined several, no library row is the selection. */}
          {facets && (
            <Filters facets={facets} archived={archived} accounts={accounts} plugins={plugins} filter={page || filters.length > 1 ? { plugin: "" } : (filters[0] ?? {})} onFilter={pickFilter}>
              <NotesTree selected={page} />
            </Filters>
          )}
        </SidebarContent>
        <SidebarFooter>
          <Syncing accounts={accounts} device={device} plugins={plugins} onOpen={openSettings} />
          <SidebarMenu>
            {!online && (
              <SidebarMenuItem className="flex h-8 items-center gap-2 px-2 text-sm text-warning-foreground" role="status">
                <WifiOffIcon className="size-4" />
                Offline
              </SidebarMenuItem>
            )}
            <SidebarMenuItem>
              <SidebarMenuButton icon={SettingsIcon} onClick={() => openSettings(stuck?.plugin)}>
                Settings
                {stuck && <TriangleAlertIcon className="ms-auto size-4 text-warning-foreground" aria-label="Needs attention" role="img" />}
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
      </Sidebar>
      {/* The content is one inset panel on the darker window, like a sheet of paper on a desk. */}
      <SidebarInset className="h-[calc(100svh-1rem)] overflow-hidden md:border">
        <TopBar
          facets={facets}
          plugins={plugins}
          filters={filters}
          onFilters={pickFilters}
          bar={page ? undefined : bar}
          view={!page || browsing ? view : undefined}
          onView={(view) => navigate({ view })}
          leading={page && page !== "graph" && <Breadcrumb pages={pages ?? []} id={page} />}
          trailing={
            browsing ? (
              page === "notes" || !page ? <Create /> : (
                <>
                  <ShareButton key={page} pageId={page} />
                  <Create folder={page} />
                </>
              )
            ) : (
              page && page !== "graph" && page !== NEW && <ShareButton key={page} pageId={page} />
            )
          }
        />
        <div className="min-h-0 flex-1">
          {browsing ? (
            <Browse folder={page === "notes" ? undefined : page} view={view} />
          ) : page ? (
            // Keyed by the page, so the open post closes when the page changes; a NEW page keeps its key once made.
            <Pane key={page === created?.id ? NEW : page} plugins={plugins} tags={facets?.tags ?? []} refresh={bookmarksChanged}>
              {/* Wait for the pages: until then a folder's id would open as a page. */}
              {page === "graph" ? <Graph current={before} /> : pages && <PageView id={page} />}
            </Pane>
          ) : accounts && (
            <FilterBar.Provider value={bar}>
              <Feed key={tagsChanged} plugins={plugins} accounts={accounts} filter={filter} onFilter={fromFeed} facets={facets} refresh={bookmarksChanged} view={view} onAdd={() => setAdding(true)} />
            </FilterBar.Provider>
          )}
        </div>
      </SidebarInset>
    </>
  );
}

/** The welcome on first run, or when the command menu asks for it; the app otherwise. */
function Root() {
  // "behind": the welcome's last step is up and the app loads under it, so the welcome can fade off a library that's already drawn.
  const [welcome, setWelcome] = useState<"open" | "behind" | "fading" | "closed">();
  useEffect(() => {
    void firstRun().then((fresh) => setWelcome(fresh ? "open" : "closed"));
    // An open post or Settings would come back over the last step as the app loads under it.
    const open = () => (navigate({ post: undefined, settings: undefined }, "replace"), setWelcome("open"));
    addEventListener("bookmarkest:welcome", open);
    return () => removeEventListener("bookmarkest:welcome", open);
  }, []);
  if (!welcome) return null;
  return (
    <>
      {welcome !== "open" && (
        <div inert={welcome !== "closed"} className="contents">
          <SidebarProvider width="15rem" shortcut={null}>
            <App />
            <Held />
          </SidebarProvider>
        </div>
      )}
      {welcome !== "closed" && (
        <Welcome
          fading={welcome === "fading"}
          // Back from the last step, the app goes again: its own keys would answer the earlier steps' keys.
          onSettle={(last) => setWelcome((w) => (w === "fading" ? w : last ? "behind" : "open"))}
          onLeave={() => setWelcome("fading")}
          onDone={() => setWelcome("closed")}
        />
      )}
    </>
  );
}

/** /p/<token>[/<page>], where the server sends a link that can edit: that page alone, signed in or not. */
const linked = /^\/p\/([\w-]+)(?:\/([^/]+))?\/?$/.exec(location.pathname);
function LinkedPage({ token, page }: { token: string; page?: string }) {
  useEffect(() => {
    const open = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      const [, token, page = ""] = id.split("/");
      // Anything but a page of this link is one of the person's own, mentioned here.
      location.assign(id.startsWith("link/") ? `/p/${token}/${encodeURIComponent(page)}` : `/?page=${encodeURIComponent(id)}`);
    };
    addEventListener("bookmarkest:open-page", open);
    return () => removeEventListener("bookmarkest:open-page", open);
  }, []);
  // Once the link stops working, the server's own page says why.
  return (
    <main className="h-svh">
      <SharedPageView address={["link", token, ...(page ? [page] : [])].join("/")} onGone={() => location.reload()} />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  // Base UI would inject a <style> tag, which the CSP blocks; index.css ships that rule instead.
  <CSPProvider disableStyleElements>
    <FluidProvider>
      <ToastProvider>
        {linked ? (
          <LinkedPage token={linked[1]!} page={linked[2] && decodeURIComponent(linked[2])} />
        ) : runtime.hosted && (!runtime.authenticated || location.hash.startsWith("#/reset/")) ? (
          <Auth runtime={runtime} />
        ) : (
          <Root />
        )}
      </ToastProvider>
    </FluidProvider>
  </CSPProvider>,
);
