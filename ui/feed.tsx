import { useEffect, useRef, useState } from "react";
import type { Account, RenderedBookmark } from "../src/contracts.ts";
import { ago, api } from "./api.ts";

const PAGE = 50;

type Props = { plugins: { id: string; name: string }[]; accounts: Account[]; refresh: number; onConnect(): void };

export function Feed({ plugins, accounts, refresh, onConnect }: Props) {
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");
  const [plugin, setPlugin] = useState<string>();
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
      <div className="empty">
        <p>No accounts yet. Connect a platform and your saved posts show up here.</p>
        <button className="primary" onClick={onConnect}>Go to Accounts</button>
      </div>
    );

  const names = Object.fromEntries(plugins.map((p) => [p.id, p.name]));
  return (
    <>
      <input
        ref={search}
        type="search"
        className="search"
        placeholder="Search bookmarks  ( / )"
        aria-label="Search bookmarks"
        value={input}
        onChange={(e) => setInput(e.target.value)}
      />
      <div className="chips" role="group" aria-label="Filter by platform">
        {[{ id: undefined, name: "All" }, ...plugins].map((p) => (
          <button key={p.id ?? ""} aria-pressed={plugin === p.id} onClick={() => setPlugin(p.id)}>
            {p.name}
          </button>
        ))}
      </div>
      {/* A new key per filter starts a fresh list instead of merging pages from two queries. */}
      <Timeline key={`${q}\n${plugin}`} q={q} plugin={plugin} refresh={refresh} names={names} />
    </>
  );
}

function Timeline({ q, plugin, refresh, names }: { q: string; plugin?: string; refresh: number; names: Record<string, string> }) {
  const [items, setItems] = useState<RenderedBookmark[]>();
  const [done, setDone] = useState(false);
  const end = useRef<HTMLDivElement>(null);

  async function load(offset: number, limit: number) {
    const page = await api("GET /api/bookmarks", { query: { q, plugin, offset, limit } });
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

  if (!items) return null;
  if (items.length === 0)
    return <p className="empty">{q || plugin ? "No bookmarks match." : "Nothing saved yet. Bookmarks appear here as accounts sync."}</p>;
  return (
    <>
      <ol className="timeline">
      {items.map((b) => (
        <li key={b.id}>
          <article className="card">
            <header>
              <span className="plugin">{names[b.plugin] ?? b.plugin}</span>
              {b.author && <span className="author">{b.author}</span>}
              <time dateTime={b.savedAt} title={new Date(b.savedAt).toLocaleString()}>
                {ago(b.savedAt)}
              </time>
              <a href={b.url} target="_blank" rel="noreferrer">
                Open original
              </a>
            </header>
            <div className="body" dangerouslySetInnerHTML={{ __html: b.html }} />
          </article>
        </li>
      ))}
      </ol>
      <div ref={end} />
    </>
  );
}
