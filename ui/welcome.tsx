import { AnimatePresence, animate, motion, MotionConfig } from "motion/react";
import { ArrowLeftIcon, CheckIcon, FileIcon, FileTextIcon, FolderIcon, LinkIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { api, totals } from "./api.ts";
import { BrandMark } from "./brand.tsx";
import type { RenderedBookmark } from "../src/contracts.ts";
import type { Plugin } from "./feed.tsx";
import { PlatformIcon } from "./filters.tsx";
import { uploadBookmarks } from "./integrations.tsx";
import { SwitchRow } from "./controls.tsx";
import { DOES } from "./palette.tsx";
import { PluginView } from "./plugin-view.tsx";
import { runtime } from "./runtime.ts";
import { navigate } from "./url.ts";
import { ACTIONS, combo, matchesBinding, type ActionId } from "./shortcuts.ts";
import { Button } from "@/components/fluid/button";
import { Checkbox } from "@/components/fluid/checkbox";
import { CommandMenu, CommandMenuEmpty, CommandMenuFooter, CommandMenuInput, CommandMenuList, formatShortcut, useIsMac, type CommandMenuItemData } from "@/components/fluid/command-menu";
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
  const [samples, setSamples] = useState<RenderedBookmark[]>([]);
  // The import's choices outlive its step, as its reads do.
  const [picked, setPicked] = useState<string[]>([]);
  const [keep, setKeep] = useState(true); // browser accounts stay on the sync schedule unless this goes off
  const keeping = useRef(keep); // for a read that ends after the switch moved
  const page = useRef<HTMLDivElement>(null);
  const moving = useRef(false); // between steps, the old step's buttons are still on screen
  const step = STEPS[at]!;
  // Leaving the last step takes the app away at once, before its keys can answer the steps' keys.
  const go = (to: number) => (step === "done" && onSettle(false), (moving.current = true), setAt([to, to > at ? 1 : -1]));
  const leave = () => (welcomed(), onLeave());
  const next = () => (at < STEPS.length - 1 ? go(at + 1) : leave());
  const brought = Object.values(results).some((r) => r.busy || r.added || r.existing);
  const added = Object.values(results).reduce((n, r) => n + (r.added ?? 0), 0);
  // The shortcuts key: none on a touch screen, and hosted has no keyboard settings to open.
  const help = keyboard && !runtime.hosted ? combo("keys") : "";

  // Fetched during the hello, so the import list is whole when it slides in.
  useEffect(() => {
    void api("GET /api/plugins").then((all) => setBrowsers(all.filter((p) => p.browser && p.available !== false)), () => {});
    void api("GET /api/samples").then(setSamples, () => {});
  }, []);

  // On the last step the app is loading underneath, and its own listeners on the window ignore what's handled:
  // there this listener goes first, in the capture phase, and no key goes past it. A button's Enter still clicks.
  const last = step === "done";
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (fading) return;
      if (last && e.key !== "Tab") e.stopImmediatePropagation();
      if (moving.current && e.key === "Enter") return e.preventDefault(); // it would press the step that's leaving
      if (last && help && matchesBinding(e, help)) return (e.preventDefault(), navigate({ settings: "keyboard" }), leave());
      if (e.defaultPrevented || typing(e.target) || (e.repeat && (e.key === "Enter" || e.key === "Escape")) || e.metaKey || e.ctrlKey || e.altKey) return;
      const down = e.key === "ArrowDown" || e.key === "j";
      // Esc on the first step leaves, for someone who opened it again from the command menu.
      if (e.key === "Escape") at > 0 ? go(at - 1) : leave();
      else if (down || e.key === "ArrowUp" || e.key === "k") {
        const items = [...page.current!.querySelectorAll<HTMLElement>("button:not(:disabled), [role=switch]")];
        const i = items.indexOf(document.activeElement as HTMLElement);
        items[i < 0 ? (down ? 0 : items.length - 1) : (i + (down ? 1 : items.length - 1)) % items.length]?.focus();
      // A choice takes Space, and Enter too until something is picked; from then Enter goes on, as a form sends.
      } else if (e.key === "Enter" && (!(e.target as Element).closest("button") || ((e.target as Element).closest("[role=checkbox]") && picked.length))) page.current!.querySelector<HTMLElement>("[data-primary]")?.click();
      else return;
      e.preventDefault();
    };
    addEventListener("keydown", onKey, last);
    return () => removeEventListener("keydown", onKey, last);
  }, [at, fading, picked.length]);

  const primary = (label: string, ghost?: boolean, onClick = next) => (
    <Button key={label} data-primary variant={ghost ? "ghost" : "primary"} className={cn(ghost && "-me-3")} shortcut="↵" onClick={onClick}>
      {label}
    </Button>
  );

  return (
    <MotionConfig reducedMotion="user">
      <motion.main
        role="dialog"
        data-welcome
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
        <Ambient samples={samples} />
        <div className="relative flex w-full max-w-[480px] flex-col gap-8">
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
                    <Title title="Bring in your bookmarks" lead="Pick browsers, or a file from another app. Nothing in them changes." />
                    <Import
                      browsers={browsers}
                      results={results}
                      onResult={(id, r) => setResults((all) => ({ ...all, [id]: { ...all[id], ...r } }))}
                      picked={picked}
                      onPick={(id) => setPicked((all) => (all.includes(id) ? all.filter((x) => x !== id) : [...all, id]))}
                      keep={keep}
                      keeping={keeping}
                      onKeep={(on) => ((keeping.current = on), setKeep(on))}
                    >
                      {(start) => (start ? primary("Import", false, start) : brought ? primary("Continue") : primary("Skip", true))}
                    </Import>
                  </>
                )}
                {step === "keys" && (
                  <>
                    <Title title="Made for the keyboard" lead="Every action has a key, and the command menu lists them all." />
                    <Keys>{primary("Continue")}</Keys>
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

// Each side's own order of the samples, so the two never run in step.
const shuffled = <T,>(list: T[]) => list.map((x) => [Math.random(), x] as const).sort(([a], [b]) => a - b).map(([, x]) => x);

/**
 * Sample posts down both edges, behind the step, fading out toward it: the plugins' own cards, as a library shows them.
 * They scroll without end, slowly, the left up and the right down, half past the window's edge. A narrow window leaves them out.
 */
function Ambient({ samples }: { samples: RenderedBookmark[] }) {
  const sides = useMemo(() => [shuffled(samples), shuffled(samples)], [samples]);
  if (!samples.length) return null;
  return sides.map((order, side) => (
    <div
      key={side}
      inert
      className={cn("fixed inset-y-0 hidden w-96 overflow-hidden opacity-40 mask-y-from-60% lg:block dark:opacity-35 dark:[&_img]:opacity-70", side ? "-end-48 mask-l-from-50%" : "-start-48 mask-r-from-50%")}
    >
      {/* Two copies one after the other; moving by one copy's height lands where it started. */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1, y: side ? ["-50%", "0%"] : ["0%", "-50%"] }}
        transition={{ opacity: { duration: 1.2 }, y: { duration: samples.length * 72, ease: "linear", repeat: Infinity } }}
        className="px-6"
      >
        {[0, 1].map((copy) => (
          <div key={copy} className="flex flex-col gap-4 pb-4">
            {order.map((b) => (
              <div key={b.id} className="rounded-2xl border bg-card p-4">
                <PluginView bookmark={b} mode="card" />
              </div>
            ))}
          </div>
        ))}
      </motion.div>
    </div>
  ));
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

// Bordered in light, where white on the page needs an edge; filled only in dark. A picked card's edge darkens.
const CARD = "flex h-14 min-w-0 items-center gap-3 rounded-xl border bg-card px-4 text-start outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring aria-checked:border-foreground/20 dark:border-transparent dark:aria-checked:border-foreground/20";

/**
 * The browsers on this computer, picked and then read in place, and other managers' export files, each chosen and read at once.
 * `keep`: the switch for the browsers' sync schedule, which `keeping` holds for reads still running.
 * `children`: the step's button beside the hint, given `start` while picked browsers wait to be read.
 */
function Import({ browsers, results, onResult, picked, onPick, keep, keeping, onKeep, children }: {
  browsers: Plugin[];
  results: Record<string, Result>;
  onResult(id: string, r: Result): void;
  picked: string[];
  onPick(id: string): void;
  keep: boolean;
  keeping: RefObject<boolean>;
  onKeep(on: boolean): void;
  children(start?: () => void): ReactNode;
}) {
  const [active, setActive] = useState<string>();
  const waiting = picked.filter((id) => !results[id]);
  const schedule = (id: string, enabled: boolean) => api("PATCH /api/accounts/:id", { id, body: { enabled } });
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
      // A working one isn't read again, and keeps what this visit added; it still takes the switch.
      else if (was.status !== "syncing") {
        if (was.enabled !== keeping.current) void schedule(id, keeping.current).catch(() => {});
        return onResult(id, { busy: false, existing: was.count });
      }
      for (;;) {
        const a = (await api("GET /api/accounts")).find((x) => x.id === id);
        const over = a?.status !== "syncing";
        onResult(id, { busy: !over, added: (a?.count ?? 0) - (was?.count ?? 0), error: a?.lastError?.split("\n")[0] });
        // The switch applies once the read is over, as turning an account off stops its sync; what was read stays either way.
        if (over) return void (a && a.enabled !== keeping.current && schedule(id, keeping.current).catch(() => {}));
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

  const card = (id: string, icon: ReactNode, name: string, onClick: () => void, extra: { hint?: string; checked?: boolean } = {}) => (
    // Busy stays focusable, so Enter and J K carry on from it.
    <button
      key={id}
      type="button"
      role={extra.checked === undefined ? undefined : "checkbox"}
      aria-checked={extra.checked}
      aria-disabled={results[id]?.busy}
      aria-description={results[id]?.error ?? extra.hint}
      className={CARD}
      onClick={() => results[id]?.busy || onClick()}
      onFocus={() => setActive(id)}
      onBlur={() => setActive(undefined)}
      onPointerEnter={() => setActive(id)}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate font-medium text-sm">{name}</span>
      {/* The box is the card's own state drawn; the card is what takes the press. */}
      {results[id] ? <Outcome result={results[id]} /> : extra.checked !== undefined && <Checkbox checked={extra.checked} tabIndex={-1} aria-hidden className="pointer-events-none border-foreground/25 data-checked:border-foreground/25" />}
    </button>
  );
  const toggle = (id: string) => (results[id] ? results[id]!.error && read(id) : onPick(id)); // a read that failed runs again
  // Turned either way, it moves the browsers already read too; one still reading takes it when it's done.
  const sync = () => (onKeep(!keep), browsers.forEach((b) => results[b.id] && !results[b.id]!.busy && void schedule(b.id, !keep).catch(() => {})));

  return (
    <>
      <input ref={input} type="file" hidden onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = ""; // so choosing the same file again still fires
          if (file) upload(file);
        }}
      />
      <div className="flex flex-col gap-6" onPointerLeave={() => setActive(undefined)}>
        {browsers.length > 0 && (
          <div className="flex flex-col gap-2">
            {/* Past four rows it scrolls, the cut faded so it reads as more. */}
            <div className={cn("grid grid-cols-2 gap-2", browsers.length > 8 && "max-h-62 overflow-y-auto mask-b-from-85%")}>
              {browsers.map((b) => card(b.id, <PlatformIcon plugin={b} className="bg-transparent" />, b.name, () => toggle(b.id), { checked: picked.includes(b.id) }))}
            </div>
            <div className="overflow-hidden rounded-xl border bg-card dark:border-transparent">
              <SwitchRow
                label={
                  <span className="flex flex-col gap-0.5 py-1">
                    <span className="font-medium">Keep bookmarks in sync</span>
                    <span className="text-muted-foreground">Pick up new bookmarks from these browsers as you save them.</span>
                  </span>
                }
                checked={keep}
                onToggle={sync}
              />
            </div>
          </div>
        )}
        <div className="flex flex-col gap-2">
          <h2 className="text-muted-foreground text-sm">From another app</h2>
          <div className="grid grid-cols-2 gap-2">
            {FILES.map((s) => card(s.id, s.site ? <PlatformIcon plugin={s} className="bg-transparent" /> : <FileIcon className="size-4 text-muted-foreground" />, s.name, () => choose(s), { hint: s.hint }))}
          </div>
        </div>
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
        {children(waiting.length ? () => waiting.forEach((id) => void read(id)) : undefined)}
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

// The command menu's rows for adding and for acting on a post, as the app's menu lists them, with their keys.
const ADDS: [ActionId, CommandMenuItemData["icon"]][] = [["add-link", LinkIcon], ["add-page", FileTextIcon], ["add-folder", FolderIcon]];
const typing = (t: EventTarget | null) => !!(t as Element).closest?.("input, textarea, [contenteditable=true]");

/**
 * The command menu's own field and rows, as a bar that opens into the menu with the app's key for it, the way it would over the library.
 * Every row carries its key as bound now, so the step shows them all.
 */
function Keys({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const caps = formatShortcut(combo("palette"), useIsMac());
  // Focus goes back to the step's heading, inside the welcome, and the field's blur closes the menu.
  const close = () => input.current?.closest("section")?.querySelector("h1")?.focus();
  const items = useMemo(
    () => [...ADDS.map((a) => [a, "Add"] as const), ...DOES.map((a) => [a, "Do"] as const)].map(([[id, icon], group]): CommandMenuItemData => ({ value: id, group, label: ACTIONS.find((a) => a.id === id)!.label, icon, shortcut: combo(id) })),
    [],
  );

  // The app's key for the menu opens and closes it from anywhere on the step.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || !matchesBinding(e, combo("palette"))) return;
      e.preventDefault();
      open ? close() : input.current?.focus();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <>
      {/* The bar keeps its place in the step; open, the menu grows down over what's below it. */}
      <div className="relative h-12">
        <div className={cn("absolute inset-x-0 top-0 z-10 flex max-h-[min(420px,60dvh)] flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground", open && "shadow-lg/10 dark:shadow-black/40")}>
          <CommandMenu items={items} query={query} onQueryChange={setQuery} onSelect={close} className="flex min-h-0 flex-1 flex-col">
            <div className="relative">
              <CommandMenuInput
                ref={input}
                aria-expanded={open}
                onFocus={() => setOpen(true)}
                // The list keeps focus in the field when a row is clicked, so a blur is leaving the menu.
                onBlur={() => (setOpen(false), setQuery(""))}
                // The first Esc clears what's typed, as the menu does; the next closes it.
                onKeyDown={(e) => e.key === "Escape" && !e.currentTarget.value && (e.preventDefault(), close())}
              />
              {!open && caps.length > 0 && <KeyCaps keys={caps} className="pointer-events-none absolute end-4 top-1/2 -translate-y-1/2" />}
            </div>
            {open && (
              <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={spring.moderate} className="flex min-h-0 flex-1 flex-col">
                <CommandMenuList />
                <CommandMenuEmpty>No results</CommandMenuEmpty>
                <CommandMenuFooter />
              </motion.div>
            )}
          </CommandMenu>
        </div>
      </div>
      {/* Under the open menu, Enter is the menu's. */}
      <div className={cn("transition-opacity", open && "pointer-events-none opacity-0")}>
        <Footer>{children}</Footer>
      </div>
    </>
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
