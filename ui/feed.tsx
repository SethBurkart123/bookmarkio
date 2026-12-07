import { useEffect, useRef, useState } from "react";
import type { Account, Api, Facets, RenderedBookmark } from "../src/contracts.ts";
import { ago, api } from "./api.ts";
import { Detail } from "./detail.tsx";

const PAGE = 50;
// Clicks on these inside a card do their own thing instead of opening the detail view.
const INTERACTIVE = "a, button, details, video, audio, input, textarea, select, label";

type Scope = { plugin?: string; collection?: string };
type Query = Omit<Api["GET /api/bookmarks"]["query"], "offset" | "limit">;
type Props = { plugins: { id: string; name: string }[]; accounts: Account[]; refresh: number; onConnect(): void };

export function Feed({ plugins, accounts, refresh, onConnect }: Props) {
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");
  const [scope, setScope] = useState<Scope>({});
  const [tag, setTag] = useState<string>();
  const [facets, setFacets] = useState<Facets>();
  const [open, setOpen] = useState<string>();
  const opener = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQ(input.trim()), 200);
    return () => clearTimeout(timer);
  }, [input]);

  useEffect(() => void api("GET /api/facets").then(setFacets), [refresh]);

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
  const query: Query = { q, ...scope, tag };
  const close = () => {
    setOpen(undefined);
    opener.current?.focus();
  };
  return (
    <div className={open ? "feed open" : "feed"}>
      {facets && <Sidebar facets={facets} scope={scope} tag={tag} onScope={setScope} onTag={setTag} />}
      <section>
        <input
          ref={search}
          type="search"
          className="search"
          placeholder="Search bookmarks  ( / )"
          aria-label="Search bookmarks"
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        {/* A new key per filter starts a fresh list instead of merging pages from two queries. */}
        <Timeline
          key={JSON.stringify(query)}
          query={query}
          refresh={refresh}
          names={names}
          onTag={setTag}
          onOpen={(id, card) => {
            opener.current = card;
            setOpen(id);
          }}
        />
      </section>
      {open && <Detail key={open} id={open} refresh={refresh} names={names} tags={facets?.tags ?? []} onClose={close} />}
    </div>
  );
}

type SidebarProps = {
  facets: Facets;
  scope: Scope;
  tag?: string;
  onScope(scope: Scope): void;
  onTag(tag?: string): void;
};

function Sidebar({ facets, scope, tag, onScope, onTag }: SidebarProps) {
  const [expanded, setExpanded] = useState(false);
  const total = facets.plugins.reduce((sum, p) => sum + p.count, 0);
  // Keep a selected tag listed after its last bookmark loses it, so it can still be unselected.
  const tags = tag && !facets.tags.some((t) => t.name === tag) ? [...facets.tags, { name: tag, count: 0 }] : facets.tags;
  return (
    <nav className="sidebar" aria-label="Filters" data-expanded={expanded || undefined}>
      <button className="toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        Filters
      </button>
      <ul>
        <li>
          <Choice name="All" count={total} pressed={!scope.plugin} onClick={() => onScope({})} />
        </li>
        {facets.plugins.map((p) => (
          <li key={p.id}>
            <Choice name={p.name} count={p.count} pressed={scope.plugin === p.id && !scope.collection} onClick={() => onScope({ plugin: p.id })} />
            <ul>
              {p.collections.map((c) => (
                <li key={c.name}>
                  <Choice
                    name={c.name}
                    count={c.count}
                    pressed={scope.plugin === p.id && scope.collection === c.name}
                    onClick={() => onScope({ plugin: p.id, collection: c.name })}
                  />
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      {tags.length > 0 && (
        <>
          <h2>Tags</h2>
          <ul>
            {tags.map((t) => (
              <li key={t.name}>
                <Choice name={`#${t.name}`} count={t.count} pressed={tag === t.name} onClick={() => onTag(tag === t.name ? undefined : t.name)} />
              </li>
            ))}
          </ul>
        </>
      )}
    </nav>
  );
}

function Choice({ name, count, pressed, onClick }: { name: string; count: number; pressed: boolean; onClick(): void }) {
  return (
    <button aria-pressed={pressed} onClick={onClick}>
      <span>{name}</span>
      <span className="count">{count}</span>
    </button>
  );
}

type TimelineProps = {
  query: Query;
  refresh: number;
  names: Record<string, string>;
  onTag(tag: string): void;
  onOpen(id: string, card: HTMLElement): void;
};

function Timeline({ query, refresh, names, onTag, onOpen }: TimelineProps) {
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

  if (!items) return null;
  if (items.length === 0)
    return <p className="empty">{Object.values(query).some(Boolean) ? "No bookmarks match." : "Nothing saved yet. Bookmarks appear here as accounts sync."}</p>;
  return (
    <>
      <ol className="timeline">
      {items.map((b) => (
        <li key={b.id}>
          <article
            className="card"
            tabIndex={0}
            onClick={(e) => {
              // A drag that selected text is not a click on the card.
              if ((e.target as Element).closest(INTERACTIVE) || getSelection()?.toString()) return;
              onOpen(b.id, e.currentTarget);
            }}
            onKeyDown={(e) => e.key === "Enter" && e.target === e.currentTarget && onOpen(b.id, e.currentTarget)}
          >
            <header>
              <span className="plugin">{names[b.plugin] ?? b.plugin}</span>
              {b.author && <span className="author">{b.author}</span>}
              <time dateTime={b.savedAt} title={new Date(b.savedAt).toLocaleString()}>
                {ago(b.savedAt)}
              </time>
              {b.note && <span title="Has a note" aria-label="Has a note">✎</span>}
              <a href={b.url} target="_blank" rel="noreferrer">
                Open original
              </a>
            </header>
            <div className="body" dangerouslySetInnerHTML={{ __html: b.html }} />
            {b.tags.length > 0 && (
              <div className="tags">
                {b.tags.map((t) => (
                  <button key={t} className="tag" onClick={() => onTag(t)}>
                    #{t}
                  </button>
                ))}
              </div>
            )}
          </article>
        </li>
      ))}
      </ol>
      <div ref={end} />
    </>
  );
}
