import { CSPProvider } from "@base-ui/react/csp-provider";
import { CircleAlertIcon } from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import type { Account, AppEvent, Facets } from "../src/contracts.ts";
import { api } from "./api.ts";
import { Integrations } from "./integrations.tsx";
import { Palette, type View } from "./palette.tsx";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  useSidebar,
} from "@/components/ui/sidebar";
import { ToastProvider, toastManager } from "@/components/ui/toast";
import { Feed, Filters, type Filter } from "./feed.tsx";
import { Storage } from "./storage.tsx";

// Matches no row of the tree, so nothing in it looks selected while Integrations or Storage is open.
const ELSEWHERE: Filter = { plugin: "\u0000" };

function App() {
  const [view, setView] = useState<View>("Library");
  const [plugins, setPlugins] = useState<{ id: string; name: string }[]>([]);
  const [accounts, setAccounts] = useState<Account[]>();
  const [facets, setFacets] = useState<Facets>();
  const [filter, setFilter] = useState<Filter>({});
  const [bookmarksChanged, setBookmarksChanged] = useState(0);
  const [online, setOnline] = useState(true);
  const { setOpenMobile } = useSidebar();

  function apply(e: AppEvent) {
    if (e.type === "account") {
      const a = e.account;
      setAccounts((list = []) => (list.some((x) => x.id === a.id) ? list.map((x) => (x.id === a.id ? a : x)) : [...list, a]));
    } else if (e.type === "account.deleted") {
      setAccounts((list = []) => list.filter((x) => x.id !== e.id));
      setBookmarksChanged((n) => n + 1);
    }
  }

  const show = (v: View) => {
    setView(v);
    setOpenMobile(false);
  };
  const pick = (f: Filter) => {
    setFilter(f);
    show("Library");
  };

  useEffect(() => void api("GET /api/facets").then(setFacets), [bookmarksChanged]);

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
    addEventListener("unhandledrejection", onRejection);
    addEventListener("focus", loadPlugins);
    return () => {
      events.close();
      clearTimeout(refresh);
      removeEventListener("unhandledrejection", onRejection);
      removeEventListener("focus", loadPlugins);
    };
  }, []);

  const names = Object.fromEntries(plugins.map((p) => [p.id, p.name]));
  const stuck = accounts?.some((a) => a.status === "paused" || a.status === "needs_auth");
  return (
    <>
      {/* Served by the API, not bundled; React 19 hoists it into <head>. */}
      <link rel="stylesheet" href="/plugins.css" precedence="plugins" />
      <Palette facets={facets} accounts={accounts ?? []} names={names} onView={show} onFilter={pick} />
      <Sidebar>
        <SidebarContent>{facets && <Filters facets={facets} accounts={accounts} filter={view === "Library" ? filter : ELSEWHERE} onFilter={pick} />}</SidebarContent>
        <SidebarFooter className="border-t">
          <SidebarMenu>
            {!online && (
              <SidebarMenuItem className="flex h-7 items-center px-2 text-warning-foreground text-xs" role="status">
                Offline
              </SidebarMenuItem>
            )}
            {(["Integrations", "Storage"] as const).map((v) => (
              <SidebarMenuItem key={v}>
                <SidebarMenuButton isActive={view === v} aria-current={view === v ? "page" : undefined} onClick={() => show(v)}>
                  {v}
                  {v === "Integrations" && stuck && <CircleAlertIcon className="ms-auto text-warning" aria-label="Needs attention" role="img" />}
                </SidebarMenuButton>
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </SidebarFooter>
      </Sidebar>
      <SidebarInset className="h-svh min-w-0 overflow-y-auto">
        {view === "Library" && accounts && (
          <Feed plugins={plugins} accounts={accounts} filter={filter} onFilter={pick} tags={facets?.tags ?? []} refresh={bookmarksChanged} onConnect={() => show("Integrations")} />
        )}
        {view === "Integrations" && accounts && <Integrations accounts={accounts} plugins={plugins} apply={apply} />}
        {view === "Storage" && <Storage />}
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
