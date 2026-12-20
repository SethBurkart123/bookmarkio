import { AnimatePresence, animate, motion, MotionConfig } from "motion/react";
import { ArrowLeftIcon, CheckIcon, FileIcon, SearchIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, totals } from "./api.ts";
import { BrandMark } from "./brand.tsx";
import type { Plugin } from "./feed.tsx";
import { PlatformIcon } from "./filters.tsx";
import { uploadBookmarks } from "./integrations.tsx";
import { runtime } from "./runtime.ts";
import { ACTIONS, combo, matchesBinding, type ActionId } from "./shortcuts.ts";
import { Button } from "@/components/fluid/button";
import { formatShortcut, useIsMac } from "@/components/fluid/command-menu";
import { Spinner } from "@/components/ui/spinner";
import { KeyCaps } from "@/lib/key-cap";
import { spring } from "@/lib/springs";
import { cn } from "@/lib/utils";

const SEEN = "bookmarkest:welcomed";
const welcomed = () => {
  try {
    localStorage.setItem(SEEN, "1");
  } catch {} // a private window: the welcome comes back next time, which is harmless
};

/** Open on the welcome once, for a library with nothing in it yet; a library that has something counts as welcomed. */
export async function firstRun() {
  try {
    if (localStorage.getItem(SEEN)) return false;
    const [accounts, bookmarks] = await Promise.all([api("GET /api/accounts"), api("GET /api/bookmarks", { query: { limit: 1 } })]);
    if (!accounts.length && !bookmarks.length) return true;
    welcomed();
  } catch {} // no storage or no server: straight to the app, which says what's wrong
  return false;
}

type Step = "hello" | "import" | "keys" | "done";
// Hosted, there is no computer to read browsers from and no file import, as in the empty library.
const STEPS: Step[] = runtime.hosted ? ["hello", "keys", "done"] : ["hello", "import", "keys", "done"];
type Result = { busy?: boolean; added?: number; existing?: number; error?: string };

const SLIDE = {
  enter: (dir: number) => ({ opacity: 0, x: 16 * dir }),
  center: { opacity: 1, x: 0 },
  exit: (dir: number) => ({ opacity: 0, x: -16 * dir }),
};

/**
 * First run: a hello, bringing in bookmarks from browsers and other managers, the keys, done.
 * Enter continues, Esc goes back, ↑ ↓ or J K move between choices. Steps take the keys they need first.
 */
export function Welcome({ onDone }: { onDone(): void }) {
  const [[at, dir], setAt] = useState([0, 1]);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [leaving, setLeaving] = useState(false);
  const page = useRef<HTMLDivElement>(null);
  const step = STEPS[at]!;
  const go = (to: number) => setAt([to, to > at ? 1 : -1]);
  const next = () => (at < STEPS.length - 1 ? go(at + 1) : (welcomed(), setLeaving(true)));
  const added = Object.values(results).reduce((n, r) => n + (r.added ?? 0), 0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const down = e.key === "ArrowDown" || e.key === "j";
      if (e.key === "Escape" && at > 0) go(at - 1);
      else if (down || e.key === "ArrowUp" || e.key === "k") {
        const items = [...page.current!.querySelectorAll<HTMLElement>("button:not(:disabled)")];
        const i = items.indexOf(document.activeElement as HTMLElement);
        items[i < 0 ? (down ? 0 : items.length - 1) : (i + (down ? 1 : items.length - 1)) % items.length]?.focus();
      } else if (e.key === "Enter" && !(e.target as Element).closest("button")) page.current!.querySelector<HTMLElement>("[data-primary]")?.click();
      else return;
      e.preventDefault();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [at]);

  const primary = (label: string, quiet?: boolean) => (
    <Button data-primary variant={quiet ? "ghost" : "primary"} shortcut="↵" onClick={next}>
      {label}
    </Button>
  );

  return (
    <MotionConfig reducedMotion="user">
      {/* In the desktop window the top strip is the title bar. */}
      <div data-drag-region className="fixed inset-x-0 top-0 h-10" />
      <motion.main
        initial={{ opacity: 0, y: 8 }}
        animate={leaving ? { opacity: 0, scale: 0.98 } : { opacity: 1, y: 0 }}
        transition={spring.slow}
        onAnimationComplete={() => leaving && onDone()}
        className="flex min-h-svh justify-center px-6 pt-16 pb-8"
      >
        <div className="flex w-full max-w-[480px] flex-col gap-8">
          <div className="flex h-8 items-center justify-between">
            {at > 0 ? (
              <Button variant="ghost" size="icon-compact" className="-ms-2 text-muted-foreground" aria-label="Back" aria-keyshortcuts="Escape" onClick={() => go(at - 1)}>
                <ArrowLeftIcon />
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-1" role="img" aria-label={`Step ${at + 1} of ${STEPS.length}`}>
              {STEPS.map((s, i) => (
                <span key={s} className={cn("h-1 rounded-full transition-[width,background-color] duration-300 ease-(--ease-out)", i === at ? "w-4 bg-foreground" : "w-1 bg-foreground/20")} />
              ))}
            </div>
          </div>
          <div ref={page}>
            <AnimatePresence mode="wait" initial={false} custom={dir}>
              <motion.section key={step} custom={dir} variants={SLIDE} initial="enter" animate="center" exit="exit" transition={spring.slow} className="flex flex-col gap-6">
                {step === "hello" && (
                  <>
                    {/* The ribbon unrolls downward, as a bookmark falls between pages. */}
                    <motion.div initial={{ clipPath: "inset(0 0 100% 0)" }} animate={{ clipPath: "inset(0 0 0% 0)" }} transition={{ type: "spring", duration: 0.7, bounce: 0.1, delay: 0.15 }}>
                      <BrandMark className="-ms-3.5 size-12" />
                    </motion.div>
                    <Title title="Welcome to Bookmarkio" lead="Everything you save, from every site, in one library." />
                    <Footer>{primary("Continue")}</Footer>
                  </>
                )}
                {step === "import" && (
                  <>
                    <Title title="Bring in your bookmarks" lead="Your originals stay as they are." />
                    <Import results={results} onResult={(id, r) => setResults((all) => ({ ...all, [id]: { ...all[id], ...r } }))} />
                    <Footer>{added ? primary("Continue") : primary("Skip", true)}</Footer>
                  </>
                )}
                {step === "keys" && (
                  <>
                    <Title title="Made for the keyboard" lead="Try them here." />
                    <Keys />
                    <Footer>{primary("Continue")}</Footer>
                  </>
                )}
                {step === "done" && <Done>{primary("Open Bookmarkio")}</Done>}
              </motion.section>
            </AnimatePresence>
          </div>
        </div>
      </motion.main>
    </MotionConfig>
  );
}

function Title({ title, lead }: { title: string; lead?: ReactNode }) {
  return (
    <header className="flex flex-col gap-2">
      <h1 className="font-semibold text-xl">{title}</h1>
      {lead && <p className="text-muted-foreground text-sm">{lead}</p>}
    </header>
  );
}

const Footer = ({ children }: { children: ReactNode }) => <div className="flex justify-end">{children}</div>;

type Source = { id: string; name: string; site?: string; plugin?: string; accept: string; hint: string };

// Raindrop and Pocket file under their own platforms; the rest are plain links.
const FILES: Source[] = [
  { id: "raindrop", name: "Raindrop.io", site: "https://raindrop.io/", plugin: "raindrop", accept: ".html,.htm,.csv,.txt", hint: "In Raindrop, Settings, Backups, then export as HTML or CSV." },
  { id: "pocket", name: "Pocket", site: "https://getpocket.com/", plugin: "pocket", accept: ".zip,.csv,.html,.htm", hint: "The zip Pocket sent you, or the CSV inside it." },
  { id: "pinboard", name: "Pinboard", site: "https://pinboard.in/", accept: ".json,.html,.htm", hint: "In Pinboard, Settings, Backup, then JSON or HTML." },
  { id: "instapaper", name: "Instapaper", site: "https://www.instapaper.com/", accept: ".csv", hint: "In Instapaper, Settings, then Export CSV." },
  { id: "file", name: "Bookmarks file", accept: ".html,.htm,.json", hint: "The HTML file any browser or bookmark manager exports." },
];

const ROW = "flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-start outline-none hover:bg-accent focus-visible:bg-accent";

/** The browsers on this computer, read in place, then other managers' export files. */
function Import({ results, onResult }: { results: Record<string, Result>; onResult(id: string, r: Result): void }) {
  const [browsers, setBrowsers] = useState<Plugin[]>([]);
  const [active, setActive] = useState<Source>();
  const input = useRef<HTMLInputElement>(null);
  const picking = useRef<Source>(undefined);
  useEffect(() => void api("GET /api/plugins").then((all) => setBrowsers(all.filter((p) => p.browser && p.available !== false))), []);

  // A new browser account syncs on its own; its count climbs until that sync ends. One read before keeps its sync.
  const read = async (id: string) => {
    onResult(id, { busy: true, error: undefined });
    try {
      const was = (await api("GET /api/accounts")).find((x) => x.id === id);
      if (was) return onResult(id, { busy: false, added: 0, existing: was.count });
      await api("POST /api/accounts", { body: { plugin: id } });
      for (let started = false; ; ) {
        const a = (await api("GET /api/accounts")).find((x) => x.id === id);
        started ||= a?.status === "syncing";
        const over = !a || (a.status !== "syncing" && (started || !!a.lastSyncedAt || !!a.lastError));
        onResult(id, { busy: !over, added: a?.count, error: a?.lastError?.split("\n")[0] });
        if (over) return;
        await new Promise((r) => setTimeout(r, 800));
      }
    } catch (e) {
      onResult(id, { busy: false, error: (e as Error).message });
    }
  };
  const choose = (s: Source) => {
    picking.current = s;
    input.current!.accept = s.accept;
    input.current!.click();
  };
  const upload = (file: File) => {
    const s = picking.current!;
    onResult(s.id, { busy: true, error: undefined });
    uploadBookmarks(file, s.plugin ? { plugin: s.plugin } : undefined).then(
      (out) => onResult(s.id, { busy: false, added: (results[s.id]?.added ?? 0) + out.added, existing: out.existing }),
      (e) => onResult(s.id, { busy: false, error: (e as Error).message }),
    );
  };

  const row = (id: string, icon: ReactNode, name: string, onClick: () => void, source?: Source) => (
    // Busy stays focusable, so Enter and J K carry on from it.
    <button key={id} type="button" className={ROW} aria-disabled={results[id]?.busy} aria-description={source?.hint} onClick={() => results[id]?.busy || onClick()} onFocus={() => setActive(source)} onPointerEnter={() => setActive(source)}>
      <span className="grid size-8 shrink-0 place-items-center rounded-lg border bg-background">{icon}</span>
      <span className="min-w-0 flex-1 truncate font-medium text-sm">{name}</span>
      <Outcome result={results[id]} />
    </button>
  );

  return (
    <div className="flex flex-col gap-3">
      <input ref={input} type="file" hidden onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = ""; // so choosing the same file again still fires
          if (file) upload(file);
        }}
      />
      <div className="divide-y overflow-hidden rounded-xl border bg-card" onPointerLeave={() => setActive(undefined)}>
        {browsers.map((b) => row(b.id, <PlatformIcon plugin={b} />, b.name, () => read(b.id)))}
        {FILES.map((s) => row(s.id, s.site ? <PlatformIcon plugin={s} /> : <FileIcon className="size-4 text-muted-foreground" />, s.name, () => choose(s), s))}
      </div>
      {/* Where to find the file, for the row under the pointer or focus; the line keeps its height so nothing moves. */}
      <div className="h-5 text-muted-foreground text-sm" aria-hidden>
        <AnimatePresence mode="wait" initial={false}>
          {active && (
            <motion.p key={active.id} initial={{ opacity: 0, y: 2 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={spring.moderate}>
              {active.hint}
            </motion.p>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

/** A row's end: working, what it added, or why it failed. */
function Outcome({ result }: { result?: Result }) {
  if (!result) return null;
  if (result.busy && !result.added) return <Spinner className="size-4 text-muted-foreground" />;
  if (result.error) return <span className="max-w-48 truncate text-destructive-foreground text-sm" title={result.error}>{result.error}</span>;
  if (!result.busy && !result.added && !result.existing) return <span className="text-muted-foreground text-sm">Nothing found</span>;
  return (
    <motion.span initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} transition={spring.slow} className="flex shrink-0 items-center gap-1.5 text-muted-foreground text-sm tabular-nums">
      {result.added || !result.existing ? <><Count n={result.added ?? 0} /> added</> : "Already saved"}
      {result.busy ? <Spinner className="size-4" /> : <CheckIcon className="size-3.5 text-foreground" />}
    </motion.span>
  );
}

/** A number that counts up to its new value. */
function Count({ n }: { n: number }) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const run = animate(shown, n, { duration: 0.6, ease: "easeOut", onUpdate: (v) => setShown(Math.round(v)) });
    return () => run.stop();
  }, [n]);
  return <>{shown.toLocaleString()}</>;
}

// Saves of the kind people keep, to try the keys on.
const SAVES = [
  { host: "youtube.com", title: "Hand-wiring a 40% keyboard", when: "18m" },
  { host: "x.com", title: "Dark mode shipped. Three lines of CSS, two weeks of arguing.", when: "2h" },
  { host: "github.com", title: "tailwindlabs/tailwindcss", when: "Mar 4" },
  { host: "en.wikipedia.org", title: "Fitts's law", when: "Feb 27" },
];
const COMMANDS: ActionId[] = ["add-link", "view", "settings"];
type Tried = "move" | "archive" | "search" | "palette";
const MOVES: Record<string, number> = { j: 1, ArrowDown: 1, k: -1, ArrowUp: -1 };
const clamp = (i: number, length: number) => Math.max(0, Math.min(length - 1, i));

/** A small library that answers the app's own keys, as they are bound now. */
function Keys() {
  const mac = useIsMac();
  const [saves, setSaves] = useState(SAVES);
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState<"search" | "palette">();
  const [command, setCommand] = useState(0);
  const [query, setQuery] = useState("");
  const [tried, setTried] = useState<Tried[]>([]);
  const shown = saves.filter((s) => s.title.toLowerCase().includes(query.toLowerCase()));
  const caps = (id: ActionId) => formatShortcut(combo(id), mac);
  const type = (q: string) => (setQuery(q), setAt(0));

  // Taken first, in the capture phase, so J K and Esc work the library and not the steps.
  // While search or the menu is open, every key but Tab stays inside it, as it would in the app.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const bare = !e.metaKey && !e.ctrlKey && !e.altKey;
      const move = bare ? MOVES[e.key] : undefined;
      let did: Tried | undefined;
      if (e.key === "Tab") return;
      if (open) {
        if (e.key === "Escape" || e.key === "Enter" || (open === "palette" && matchesBinding(e, combo("palette")))) {
          setOpen(undefined);
          if (e.key === "Escape" && open === "search") type("");
        } else if (open === "palette" && move) setCommand((i) => clamp(i + move, COMMANDS.length));
        else if (open === "search" && e.key === "Backspace") type(query.slice(0, -1));
        else if (open === "search" && e.key.length === 1 && bare) type(query + e.key);
      } else if (move) {
        setAt((i) => clamp(i + move, shown.length));
        did = "move";
      } else if (matchesBinding(e, combo("archive")) && shown[at]) {
        // The last one going brings them all back, so there is always something to try.
        setSaves((all) => (all.length > 1 ? all.filter((s) => s !== shown[at]) : SAVES));
        setAt((i) => clamp(i, shown.length - 1));
        did = "archive";
      } else if (matchesBinding(e, combo("search"))) (setOpen("search"), (did = "search"));
      else if (matchesBinding(e, combo("palette"))) (setOpen("palette"), setCommand(0), (did = "palette"));
      else return;
      e.preventDefault();
      if (did) setTried((t) => (t.includes(did) ? t : [...t, did]));
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [open, shown, at, query]);

  const TRY: [Tried, string[], string][] = [
    ["move", ["J", "K"], "Move"],
    ["archive", caps("archive"), "Archive"],
    ["search", caps("search"), "Search"],
    ["palette", caps("palette"), "Commands"],
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="relative overflow-hidden rounded-xl border bg-card" aria-hidden>
        <div className={cn("flex h-11 items-center gap-2 border-b px-4 text-sm", open === "search" ? "text-foreground" : "text-muted-foreground")}>
          <SearchIcon className="size-4" />
          <span className="flex flex-1 items-center">
            {query || (open !== "search" && "Search")}
            {open === "search" && <motion.span className="ms-px h-4 w-px bg-foreground" animate={{ opacity: [1, 0] }} transition={{ duration: 0.6, repeat: Infinity, repeatType: "reverse" }} />}
          </span>
          {open !== "search" && <KeyCaps keys={caps("search")} />}
        </div>
        <ul className="flex h-42 flex-col p-1">
          <AnimatePresence initial={false}>
            {shown.map((s, i) => (
              <motion.li
                key={s.title}
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 40 }}
                exit={{ opacity: 0, height: 0, x: 24 }}
                transition={spring.slow}
                className={cn("flex shrink-0 items-center gap-3 overflow-hidden rounded-lg px-3 text-sm", i === at && "bg-accent")}
              >
                <PlatformIcon plugin={{ id: s.host, name: s.host.split(".").at(-2)!, site: `https://${s.host}/` }} />
                <span className="min-w-0 flex-1 truncate">{s.title}</span>
                <span className="text-muted-foreground tabular-nums">{s.when}</span>
              </motion.li>
            ))}
          </AnimatePresence>
        </ul>
        <AnimatePresence>
          {open === "palette" && (
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={spring.moderate} className="absolute inset-0 grid place-items-center bg-card/80 px-6">
              <motion.div
                initial={{ scale: 0.97 }}
                animate={{ scale: 1 }}
                exit={{ scale: 0.97 }}
                transition={spring.moderate}
                className="w-full rounded-xl border bg-popover p-1 text-sm shadow-lg dark:bg-accent"
              >
                {COMMANDS.map((id, i) => (
                  <div key={id} className={cn("flex h-9 items-center justify-between rounded-lg px-3", i === command && "bg-accent")}>
                    {ACTIONS.find((a) => a.id === id)!.label}
                    <KeyCaps keys={caps(id)} />
                  </div>
                ))}
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      <ul className="grid grid-cols-[auto_1fr_auto_1fr] items-center gap-x-3 gap-y-2 text-sm">
        {TRY.map(([id, keys, label]) => {
          const done = tried.includes(id);
          return (
            <li key={id} className={cn("col-span-2 grid grid-cols-subgrid items-center transition-colors", done ? "text-foreground" : "text-muted-foreground")}>
              <KeyCaps keys={keys} />
              <span className="flex items-center gap-2">
                {label}
                <AnimatePresence>{done && <motion.span initial={{ opacity: 0, scale: 0.5 }} animate={{ opacity: 1, scale: 1 }} transition={spring.slow}><CheckIcon className="size-3.5" /></motion.span>}</AnimatePresence>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The whole library's size, not the sum of the rows: the same link from two browsers is one bookmark. */
function Done({ children }: { children: ReactNode }) {
  const mac = useIsMac();
  const [total, setTotal] = useState(0);
  useEffect(() => void api("GET /api/bookmarks", { query: { limit: 1 } }).then((r) => setTotal(totals.get(r) ?? r.length)), []);
  return (
    <>
      <Title title="You're all set" lead={total > 0 && <><Count n={total} /> {total === 1 ? "bookmark is" : "bookmarks are"} in your library.</>} />
      <p className="flex items-center gap-2 text-muted-foreground text-sm">
        Press <KeyCaps keys={formatShortcut(combo("keys"), mac)} /> for every shortcut.
      </p>
      <Footer>{children}</Footer>
    </>
  );
}
