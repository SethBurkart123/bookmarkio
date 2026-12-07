import { CSPProvider } from "@base-ui/react/csp-provider";
import { BookmarkIcon, HardDriveIcon, LibraryIcon, UsersIcon, WifiOffIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Account, AppEvent, Facets } from "../src/contracts.ts";
import { Accounts } from "./accounts.tsx";
import { api } from "./api.ts";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  useSidebar,
} from "@/components/ui/sidebar";
import { ToastProvider, toastManager } from "@/components/ui/toast";
import { Feed, Filters, type Filter } from "./feed.tsx";
import { Storage } from "./storage.tsx";

const VIEWS = [
  ["Feed", LibraryIcon],
  ["Accounts", UsersIcon],
  ["Storage", HardDriveIcon],
] as const;

function App() {
  const [view, setView] = useState<(typeof VIEWS)[number][0]>("Feed");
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

  useEffect(() => void api("GET /api/facets").then(setFacets), [bookmarksChanged]);

  useEffect(() => {
    const loadAccounts = () => api("GET /api/accounts").then(setAccounts);
    api("GET /api/plugins").then(setPlugins);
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
    const onRejection = (e: PromiseRejectionEvent) =>
      toastManager.add({ type: "error", title: e.reason instanceof Error ? e.reason.message : String(e.reason) });
    addEventListener("unhandledrejection", onRejection);
    return () => {
      events.close();
      clearTimeout(refresh);
      removeEventListener("unhandledrejection", onRejection);
    };
  }, []);

  const attention = accounts?.filter((a) => a.status === "paused" || a.status === "needs_auth").length;
  return (
    <>
      {/* Served by the API, not bundled; React 19 hoists it into <head>. */}
      <link rel="stylesheet" href="/plugins.css" precedence="plugins" />
      <Sidebar>
        <SidebarHeader className="flex-row items-center gap-2 px-4 pt-4 font-semibold text-foreground">
          <BookmarkIcon className="size-4" /> bookmarkest
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarMenu>
              {VIEWS.map(([v, Icon]) => (
                <SidebarMenuItem key={v}>
                  <SidebarMenuButton
                    isActive={view === v}
                    aria-current={view === v ? "page" : undefined}
                    onClick={() => {
                      setView(v);
                      setOpenMobile(false);
                    }}
                  >
                    <Icon />
                    <span>{v}</span>
                  </SidebarMenuButton>
                  {v === "Accounts" && attention ? (
                    <SidebarMenuBadge className="bg-destructive/12 text-destructive-foreground" aria-label={`${attention} need attention`}>
                      {attention}
                    </SidebarMenuBadge>
                  ) : null}
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
          {view === "Feed" && facets && <Filters facets={facets} filter={filter} onFilter={setFilter} />}
        </SidebarContent>
      </Sidebar>
      <SidebarInset>
        {!online && (
          <Alert variant="warning" className="m-4 mb-0 w-auto" role="status">
            <WifiOffIcon />
            <AlertDescription>Lost the connection to the server. Reconnecting…</AlertDescription>
          </Alert>
        )}
        {view === "Feed" && accounts && (
          <Feed plugins={plugins} accounts={accounts} filter={filter} onFilter={setFilter} tags={facets?.tags ?? []} refresh={bookmarksChanged} onConnect={() => setView("Accounts")} />
        )}
        {view === "Accounts" && accounts && <Accounts accounts={accounts} plugins={plugins} apply={apply} />}
        {view === "Storage" && <Storage />}
      </SidebarInset>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  // Base UI would inject a <style> tag, which the CSP blocks; index.css ships that rule instead.
  <CSPProvider disableStyleElements>
    <ToastProvider>
      <SidebarProvider>
        <App />
      </SidebarProvider>
    </ToastProvider>
  </CSPProvider>,
);
