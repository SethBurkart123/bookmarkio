import { AnimatePresence, animate, motion, MotionConfig, type Transition } from "motion/react";
import { ArrowLeftIcon, CheckIcon, FileIcon, SearchIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, totals } from "./api.ts";
import { BrandMark } from "./brand.tsx";
import type { Plugin } from "./feed.tsx";
import { PlatformIcon } from "./filters.tsx";
import { uploadBookmarks } from "./integrations.tsx";
import { runtime } from "./runtime.ts";
import { navigate } from "./url.ts";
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

// Hosted, there is no computer to read browsers from, no file import and no keyboard settings; a touch screen has no keys to try.
const keyboard = !matchMedia("(pointer: coarse)").matches;
const STEPS = (["hello", "import", "keys", "done"] as const).filter((s) => !(s === "import" && runtime.hosted) && !(s === "keys" && !keyboard));
type Result = { busy?: boolean; added?: number; existing?: number; error?: string };

const SLIDE = {
  enter: (dir: number) => ({ opacity: 0, x: 16 * dir }),
  center: { opacity: 1, x: 0 },
  exit: (dir: number) => ({ opacity: 0, x: -16 * dir }),
};

/**
 * First run: a hello, bringing in bookmarks from browsers and other managers, the keys, done.
 * Enter continues, Esc goes back, ↑ ↓ or J K move between choices. Steps take the keys they need first.
 * `onSettle`: a step has slid in, and whether it's the last, where the app loads underneath. `fading`: leaving, over the app.
 */
export function Welcome({ fading, onSettle, onLeave, onDone }: { fading: boolean; onSettle(last: boolean): void; onLeave(): void; onDone(): void }) {
  const [[at, dir], setAt] = useState([0, 1]);
  const [results, setResults] = useState<Record<string, Result>>({});
  const [browsers, setBrowsers] = useState<Plugin[]>([]);
  const page = useRef<HTMLDivElement>(null);
  const moving = useRef(false); // between steps, the old step's buttons are still on screen
  const step = STEPS[at]!;
  // Leaving the last step takes the app away at once, before its keys can answer the steps' keys.
  const go = (to: number) => (step === "done" && onSettle(false), (moving.current = true), setAt([to, to > at ? 1 : -1]));
  const leave = () => (welcomed(), onLeave());
  const next = () => (at < STEPS.length - 1 ? go(at + 1) : leave());
  const brought = Object.values(results).some((r) => r.added || r.existing);
  const added = Object.values(results).reduce((n, r) => n + (r.added ?? 0), 0);
  // The shortcuts key: none on a touch screen, and hosted has no keyboard settings to open.
  const help = keyboard && !runtime.hosted ? combo("keys") : "";

  // Fetched during the hello, so the import list is whole when it slides in.
  useEffect(() => void api("GET /api/plugins").then((all) => setBrowsers(all.filter((p) => p.browser && p.available !== false)), () => {}), []);

  // On the last step the app is loading underneath, and its own listeners on the window ignore what's handled:
  // there this listener goes first, in the capture phase, and no key goes past it. A button's Enter still clicks.
  const last = step === "done";
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (fading) return;
      if (last && e.key !== "Tab") e.stopImmediatePropagation();
      if (moving.current && e.key === "Enter") return e.preventDefault(); // it would press the step that's leaving
      if (last && help && matchesBinding(e, help)) return (e.preventDefault(), navigate({ settings: "keyboard" }), leave());
      if (e.defaultPrevented || (e.repeat && (e.key === "Enter" || e.key === "Escape")) || e.metaKey || e.ctrlKey || e.altKey) return;
      const down = e.key === "ArrowDown" || e.key === "j";
      // Esc on the first step leaves, for someone who opened it again from the command menu.
      if (e.key === "Escape") at > 0 ? go(at - 1) : leave();
      else if (down || e.key === "ArrowUp" || e.key === "k") {
        const items = [...page.current!.querySelectorAll<HTMLElement>("button:not(:disabled)")];
        const i = items.indexOf(document.activeElement as HTMLElement);
        items[i < 0 ? (down ? 0 : items.length - 1) : (i + (down ? 1 : items.length - 1)) % items.length]?.focus();
      } else if (e.key === "Enter" && !(e.target as Element).closest("button")) page.current!.querySelector<HTMLElement>("[data-primary]")?.click();
      else return;
      e.preventDefault();
    };
    addEventListener("keydown", onKey, last);
    return () => removeEventListener("keydown", onKey, last);
  }, [at, fading]);

  const primary = (label: string, ghost?: boolean) => (
    <Button key={label} data-primary variant={ghost ? "ghost" : "primary"} className={cn(ghost && "-me-3")} shortcut="↵" onClick={next}>
      {label}
    </Button>
  );

  return (
    <MotionConfig reducedMotion="user">
      <motion.main
        role="dialog"
        aria-modal
        aria-label="Welcome"
        initial={{ opacity: 0, y: 8 }}
        animate={fading ? { opacity: 0, scale: 0.98 } : { opacity: 1, y: 0 }}
        transition={spring.slow}
        onAnimationComplete={() => fading && onDone()}
        className={cn("fixed inset-0 z-50 flex justify-center overflow-y-auto bg-sidebar px-6 pt-16 pb-8", fading && "pointer-events-none")}
      >
        {/* In the desktop window the top strip is the title bar. */}
        <div data-drag-region className="fixed inset-x-0 top-0 h-10" />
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
              <motion.section
                key={step}
                custom={dir}
                variants={SLIDE}
                initial="enter"
                animate="center"
                exit="exit"
                transition={spring.slow}
                onAnimationComplete={(to) => to === "center" && ((moving.current = false), onSettle(step === "done"))}
                className="flex flex-col gap-6"
              >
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
                    <Import browsers={browsers} results={results} onResult={(id, r) => setResults((all) => ({ ...all, [id]: { ...all[id], ...r } }))}>
                      {brought ? primary("Continue") : primary("Skip", true)}
                    </Import>
                  </>
                )}
                {step === "keys" && (
                  <>
                    <Title title="Made for the keyboard" lead="Try each key here." />
                    <Keys />
                    <Footer>{primary("Continue")}</Footer>
                  </>
                )}
                {step === "done" && <Done added={added} help={help}>{primary("Open Bookmarkio")}</Done>}
              </motion.section>
            </AnimatePresence>
          </div>
        </div>
      </motion.main>
    </MotionConfig>
  );
}

// Stable, so it runs when the heading mounts and not on every render.
const focusOnMount = (el: HTMLElement | null) => el?.focus();

function Title({ title, lead }: { title: string; lead?: ReactNode }) {
  return (
    <header className="flex flex-col gap-2">
      {/* Focused as the step opens, so a screen reader announces it; Enter and J K still work from here. */}
      <h1 tabIndex={-1} ref={focusOnMount} className="font-semibold text-xl outline-none">{title}</h1>
      {lead && <p className="text-muted-foreground text-sm">{lead}</p>}
    </header>
  );
}

const Footer = ({ children }: { children: ReactNode }) => <div className="flex items-center justify-end gap-4">{children}</div>;

type Source = { id: string; name: string; site?: string; plugin?: string; accept: string; hint: string };

// Raindrop and Pocket file under their own platforms; the rest are plain links.
const FILES: Source[] = [
  { id: "raindrop", name: "Raindrop.io", site: "https://raindrop.io/", plugin: "raindrop", accept: ".html,.htm,.csv,.txt", hint: "Choose a backup from Raindrop's settings." },
  { id: "pocket", name: "Pocket", site: "https://getpocket.com/", plugin: "pocket", accept: ".zip,.csv,.html,.htm", hint: "Choose the zip or CSV that Pocket sent you." },
  { id: "pinboard", name: "Pinboard", site: "https://pinboard.in/", accept: ".json,.html,.htm", hint: "Choose a JSON or HTML backup from Pinboard." },
  { id: "instapaper", name: "Instapaper", site: "https://www.instapaper.com/", accept: ".csv", hint: "Choose the CSV that Instapaper exports." },
  { id: "file", name: "Bookmarks file", accept: ".html,.htm,.json", hint: "Choose an HTML export from any browser." },
];

const ROW = "flex min-h-12 w-full items-center gap-3 px-4 py-2 text-start outline-none hover:bg-hover focus-visible:bg-accent";

/** The browsers on this computer, read in place, then other managers' export files. `children`: the step's button, beside the hint. */
function Import({ browsers, results, onResult, children }: { browsers: Plugin[]; results: Record<string, Result>; onResult(id: string, r: Result): void; children: ReactNode }) {
  const [active, setActive] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const picking = useRef<Source>(undefined);

  // A browser's account is syncing as soon as it's connected or resumed; its count climbs until that sync ends.
  const read = async (id: string) => {
    onResult(id, { busy: true, error: undefined });
    try {
      const was = (await api("GET /api/accounts")).find((x) => x.id === id);
      if (!was) await api("POST /api/accounts", { body: { plugin: id } });
      // A failed read runs again, as Resume in Settings does; a sync already running is watched.
      else if (was.status !== "syncing" && (was.lastError || was.status === "paused")) await api("POST /api/accounts/:id/resume", { id });
      // A working one isn't read again, and keeps what this visit added.
      else if (was.status !== "syncing") return onResult(id, { busy: false, existing: was.count });
      for (;;) {
        const a = (await api("GET /api/accounts")).find((x) => x.id === id);
        const over = a?.status !== "syncing";
        onResult(id, { busy: !over, added: (a?.count ?? 0) - (was?.count ?? 0), error: a?.lastError?.split("\n")[0] });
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

  // Once a row has brought something in, how to export its file no longer helps.
  const done = active && (results[active]?.added || results[active]?.existing);
  const line = active && (results[active]?.error ?? (done ? undefined : FILES.find((s) => s.id === active)?.hint));

  const row = (id: string, icon: ReactNode, name: string, onClick: () => void, source?: Source) => (
    // Busy stays focusable, so Enter and J K carry on from it.
    <button key={id} type="button" className={ROW} aria-disabled={results[id]?.busy} aria-description={results[id]?.error ?? source?.hint} onClick={() => results[id]?.busy || onClick()} onFocus={() => setActive(id)} onBlur={() => setActive(undefined)} onPointerEnter={() => setActive(id)}>
      <span className="grid size-8 shrink-0 place-items-center rounded-lg border">{icon}</span>
      <span className="min-w-0 flex-1 truncate font-medium text-sm">{name}</span>
      <Outcome result={results[id]} />
    </button>
  );

  return (
    <>
      <input ref={input} type="file" hidden onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = ""; // so choosing the same file again still fires
          if (file) upload(file);
        }}
      />
      <div className="divide-y overflow-hidden rounded-xl border bg-card" onPointerLeave={() => setActive(undefined)}>
        {browsers.map((b) => row(b.id, <PlatformIcon plugin={b} className="bg-transparent" />, b.name, () => read(b.id)))}
        {FILES.map((s) => row(s.id, s.site ? <PlatformIcon plugin={s} className="bg-transparent" /> : <FileIcon className="size-4 text-muted-foreground" />, s.name, () => choose(s), s))}
      </div>
      <Footer>
        {/* For the row under the pointer or focus: why it failed, else where to find its file. */}
        <div className="min-w-0 flex-1 text-muted-foreground text-sm" aria-hidden>
          {line && (
            <motion.p key={line} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={spring.moderate} title={line} className={results[active!]?.error ? "text-destructive-foreground" : "truncate"}>
              {line}
            </motion.p>
          )}
        </div>
        {children}
      </Footer>
    </>
  );
}

/** A row's end: working, what it added, or why it failed. */
function Outcome({ result }: { result?: Result }) {
  if (!result) return null;
  if (result.busy && !result.added) return <Spinner className="size-4 text-muted-foreground" />;
  if (result.error) return <span className="text-destructive-foreground text-sm">Couldn't import</span>;
  if (!result.busy && !result.added && !result.existing) return <span className="text-muted-foreground text-sm">Nothing found</span>;
  return (
    <motion.span initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} transition={spring.slow} className="flex shrink-0 items-center gap-1.5 text-muted-foreground text-sm tabular-nums">
      {result.added || !result.existing ? <><Count n={result.added ?? 0} /> added</> : "Already saved"}
      {result.busy ? <Spinner className="size-4" /> : <motion.span initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.6 }}><CheckIcon className="size-3.5 text-foreground" /></motion.span>}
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
  { host: "x.com", title: "Dark mode shipped. Took two weeks of arguing.", when: "2h" },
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
  const [find, setFind] = useState("");
  const [tried, setTried] = useState<Tried[]>([]);
  const shown = saves.filter((s) => s.title.toLowerCase().includes(query.toLowerCase()));
  const commands = COMMANDS.map((id) => ACTIONS.find((a) => a.id === id)!).filter((a) => a.label.toLowerCase().includes(find.toLowerCase()));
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
          setFind("");
          if (e.key === "Escape" && open === "search") type("");
        } else if (open === "palette" && (e.key === "ArrowDown" || e.key === "ArrowUp")) setCommand((i) => clamp(i + MOVES[e.key]!, commands.length));
        else if (!bare) return; // the browser's and the app window's own shortcuts still work
        else if (e.key === "Backspace" || e.key.length === 1) {
          const edit = (q: string) => (e.key === "Backspace" ? q.slice(0, -1) : q + e.key);
          if (open === "search") type(edit(query));
          else (setFind(edit), setCommand(0));
        }
      } else if (e.key === "Escape" && query) type(""); // as in the app, Esc clears a search before anything else
      else if (move) {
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
  }, [open, shown, at, query, commands.length]);

  // An action unbound in Settings has nothing to try.
  const TRY = ([
    ["move", ["J", "K"], "Move"],
    ["archive", caps("archive"), "Archive"],
    ["search", caps("search"), "Search"],
    ["palette", caps("palette"), "Commands"],
  ] satisfies [Tried, string[], string][]).filter(([, keys]) => keys.length);

  return (
    <div className="flex flex-col gap-4">
      <div className="relative overflow-hidden rounded-xl border bg-card" aria-hidden>
        <div className={cn("flex h-11 items-center gap-2 border-b px-4 text-sm", query || open === "search" ? "text-foreground" : "text-muted-foreground")}>
          <SearchIcon className="size-4" />
          <span className="flex flex-1 items-center">
            {query || (open !== "search" && "Search")}
            {open === "search" && <motion.span className="ms-px h-4 w-px bg-foreground" animate={{ opacity: [1, 1, 0, 0] }} transition={{ duration: 1.06, times: [0, 0.5, 0.5, 1], repeat: Infinity, ease: "linear" }} />}
          </span>
        </div>
        <ul className="relative isolate flex h-42 flex-col p-1">
          {shown.length > 0 && <Highlight index={at} height={40} transition={spring.slow} />}
          <AnimatePresence initial={false}>
            {shown.map((s, i) => (
              <motion.li
                key={s.title}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1, height: 40 }}
                exit={{ opacity: 0, height: 0, x: 24 }}
                transition={spring.slow}
                className="flex shrink-0 items-center gap-3 overflow-hidden px-3 text-sm"
              >
                <PlatformIcon plugin={{ id: s.host, name: s.host.split(".").at(-2)!, site: `https://${s.host}/` }} />
                <span className="min-w-0 flex-1 truncate">{s.title}</span>
                <span className="text-muted-foreground tabular-nums">{s.when}</span>
              </motion.li>
            ))}
          </AnimatePresence>
          {!shown.length && <li className="px-3 py-2.5 text-muted-foreground text-sm">No matches</li>}
        </ul>
        {open === "palette" && (
          // The menu takes the library's place, its input where the search row was, as the app's menu covers what's under it.
          // Opaque from the first frame, so the two lists never show through each other; only what's on it fades in.
          <div className="absolute inset-0 bg-card text-sm">
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={spring.moderate}>
              <div className={cn("flex h-11 items-center gap-2 border-b px-4", !find && "text-muted-foreground")}>
                <SearchIcon className="size-4" />
                {find || "Type a command"}
              </div>
              <div className="relative isolate p-1">
                {commands.length > 0 && <Highlight index={command} height={36} />}
                {commands.map((a) => (
                  <div key={a.id} className="flex h-9 items-center justify-between px-3">
                    {a.label}
                    <KeyCaps keys={caps(a.id)} />
                  </div>
                ))}
                {!commands.length && <p className="px-3 py-2 text-muted-foreground">No matches</p>}
              </div>
            </motion.div>
          </div>
        )}
      </div>
      <ul className="grid grid-cols-[auto_1fr_auto_1fr] items-center gap-x-3 gap-y-2 text-sm">
        {TRY.map(([id, keys, label]) => {
          const done = tried.includes(id);
          return (
            <li key={id} className={cn("col-span-2 grid grid-cols-subgrid items-center transition-colors", done ? "text-foreground" : "text-muted-foreground")}>
              {/* Either of J K, not both at once: spaced apart from a combo's caps. */}
              <KeyCaps keys={keys} className={cn("justify-self-end", id === "move" && "gap-1.5")} />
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

/** `added`: what the import rows have brought in so far; a browser may still be reading, so the total follows it. `help`: the shortcuts key, which Welcome answers. */
function Done({ added, help, children }: { added: number; help: string; children: ReactNode }) {
  const mac = useIsMac();
  const [total, setTotal] = useState(0);
  // The library's size, not the rows' sum: the same link from two browsers is one bookmark.
  useEffect(() => void api("GET /api/bookmarks", { query: { limit: 1 } }).then((r) => setTotal(totals.get(r) ?? r.length), () => {}), [added]);
  const keys = help ? formatShortcut(help, mac) : [];
  return (
    <>
      <Title
        title="You're all set"
        lead={
          (total > 0 || keys.length > 0) && (
            <>
              {total > 0 && `${total.toLocaleString()} ${total === 1 ? "bookmark is" : "bookmarks are"} in your library. `}
              {keys.length > 0 && <>Press <KeyCaps keys={keys} className="mx-0.5 align-middle" /> to see every shortcut.</>}
            </>
          )
        }
      />
      <Footer>{children}</Footer>
    </>
  );
}

/** The selection in a list of rows `height` tall inside 4px of padding: one shape that slides from row to row. `transition`: the rows' own, where they collapse. */
const Highlight = ({ index, height, transition = spring.moderate }: { index: number; height: number; transition?: Transition }) => (
  <motion.span initial={false} animate={{ y: index * height }} transition={transition} style={{ height }} className="absolute inset-x-1 top-1 -z-10 rounded-lg bg-accent" />
);
