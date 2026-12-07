import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Account, AppEvent } from "../src/contracts.ts";
import { Accounts } from "./accounts.tsx";
import { api } from "./api.ts";
import { Feed } from "./feed.tsx";
import { Storage } from "./storage.tsx";

const VIEWS = ["Feed", "Accounts", "Storage"] as const;

function App() {
  const [view, setView] = useState<(typeof VIEWS)[number]>("Feed");
  const [plugins, setPlugins] = useState<{ id: string; name: string }[]>([]);
  const [accounts, setAccounts] = useState<Account[]>();
  const [bookmarksChanged, setBookmarksChanged] = useState(0);
  const [online, setOnline] = useState(true);
  const [error, setError] = useState<string>();

  function apply(e: AppEvent) {
    if (e.type === "account") {
      const a = e.account;
      setAccounts((list = []) => (list.some((x) => x.id === a.id) ? list.map((x) => (x.id === a.id ? a : x)) : [...list, a]));
    } else if (e.type === "account.deleted") {
      setAccounts((list = []) => list.filter((x) => x.id !== e.id));
      setBookmarksChanged((n) => n + 1);
    }
  }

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
    const onRejection = (e: PromiseRejectionEvent) => setError(e.reason instanceof Error ? e.reason.message : String(e.reason));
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
      <header className="top">
        <nav aria-label="Views">
          {VIEWS.map((v) => (
            <button key={v} aria-current={view === v ? "page" : undefined} onClick={() => setView(v)}>
              {v}
              {v === "Accounts" && attention ? <span className="badge" aria-label={`, ${attention} need attention`}>{attention}</span> : null}
            </button>
          ))}
        </nav>
      </header>
      {!online && <p className="banner" role="status">Lost the connection to the server. Reconnecting…</p>}
      {error && (
        <p className="banner error" role="alert">
          {error}
          <button onClick={() => setError(undefined)}>Dismiss</button>
        </p>
      )}
      <main className={view === "Feed" ? "wide" : undefined}>
        {view === "Feed" && accounts && <Feed plugins={plugins} accounts={accounts} refresh={bookmarksChanged} onConnect={() => setView("Accounts")} />}
        {view === "Accounts" && accounts && <Accounts accounts={accounts} plugins={plugins} apply={apply} />}
        {view === "Storage" && <Storage />}
      </main>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
