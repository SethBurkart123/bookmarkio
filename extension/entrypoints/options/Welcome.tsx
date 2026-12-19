import { ArrowLeftIcon, ArrowRightIcon, BookmarkIcon, CheckIcon, MousePointerClickIcon, PinIcon, RadioIcon, ShieldCheckIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { turnOff, turnOn } from "../../lib/actions";
import { updateCapture, type CatalogPlugin, type Status } from "../../lib/capture";
import { useStatus } from "../../lib/use-status";
import { Button, cn, Kbd, listOf, Mark, PlatformMark, siteOf, Switch } from "../../components/ui";
import { UserScriptsGuide } from "./Guide";
import { Connect } from "./Connect";

type StepId = "connect" | "choose" | "platforms" | "scripts" | "done";

const finish = async (mode: "saver" | "capture") => {
  await browser.storage.local.set({ setupDone: true });
  if (mode === "saver") await updateCapture((c) => ({ ...c, on: false }));
};

/** First run: connect, choose between the plain saver and passive capture, pick platforms, allow user scripts. */
export function Welcome({ onExit }: { onExit(): void }) {
  const [status, reload] = useStatus(1000);
  const [step, setStep] = useState<StepId>("connect");
  const [mode, setMode] = useState<"saver" | "capture">();

  if (!status) return <Shell step={0} total={4}><div className="h-80" /></Shell>;

  const capturePlugins = status.catalog;
  const steps: StepId[] = mode === "saver" ? ["connect", "choose", "done"] : ["connect", "choose", "platforms", "scripts", "done"];
  const index = steps.indexOf(step);
  const next = () => setStep(steps[index + 1] ?? "done");
  const back = index > 0 ? () => setStep(steps[index - 1]!) : undefined;

  return (
    <Shell step={index} total={steps.length - 1} back={step !== "done" ? back : undefined}>
      {step === "connect" && (
        <Page
          title="Welcome to Bookmarkio"
          lead="Save any page or link in one click, from the toolbar or the right-click menu. First, let's make sure this browser can reach your library."
        >
          <Connect status={status} onConnected={reload} />
          <Footer>
            <Button size="lg" disabled={status.connection !== "ok"} onClick={next}>Continue <ArrowRightIcon /></Button>
          </Footer>
        </Page>
      )}

      {step === "choose" && (
        <Page title="Back up what you save, as you browse?" lead={capturePlugins.length
          ? `When you bookmark, like or repost on ${listOf(capturePlugins.map((p) => p.name))}, Bookmarkio can keep a copy without you doing anything.`
          : "When you save something on a supported site, Bookmarkio can keep a copy without you doing anything."}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Choice
              icon={<RadioIcon />}
              title="Capture what I save"
              badge="Recommended"
              body="Only the posts you save are sent, to your own Bookmarkio. Posts you scroll past stay in the page."
              selected={mode === "capture"}
              onClick={() => {
                setMode("capture");
                void updateCapture((c) => ({ ...c, on: true }));
              }}
            />
            <Choice
              icon={<BookmarkIcon />}
              title="Just the saver"
              body="Save the page you're on or paste a link. You can turn on capture later in settings."
              selected={mode === "saver"}
              onClick={() => setMode("saver")}
            />
          </div>
          <Footer>
            <Button size="lg" disabled={!mode} onClick={async () => {
              if (mode === "saver") await finish("saver");
              setStep(mode === "saver" ? "done" : "platforms");
            }}>
              Continue <ArrowRightIcon />
            </Button>
          </Footer>
        </Page>
      )}

      {step === "platforms" && (
        <Page title="Which sites should it capture?" lead="Your browser will ask to let Bookmarkio read each site you turn on. It only reads the requests that list what you've saved.">
          <Platforms status={status} />
          <Footer>
            <Button size="lg" disabled={!Object.values(status.capture.plugins).some((p) => p.on)} onClick={next}>Continue <ArrowRightIcon /></Button>
          </Footer>
        </Page>
      )}

      {step === "scripts" && (
        <Page title="One switch in your browser" lead="Capture runs as user scripts, the same way script managers like Tampermonkey work. Browsers keep that off until you allow it, once.">
          <UserScriptsGuide state={status.userScripts} />
          <Footer>
            <Button size="lg" variant={status.userScripts === "on" ? "primary" : "ghost"} onClick={async () => {
              await finish("capture");
              next();
            }}>
              {status.userScripts === "on" ? <>Continue <ArrowRightIcon /></> : "I'll do this later"}
            </Button>
          </Footer>
        </Page>
      )}

      {step === "done" && <Done status={status} mode={mode ?? "saver"} onExit={onExit} />}
    </Shell>
  );
}

function Shell({ step, total, back, children }: { step: number; total: number; back?: () => void; children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col items-center px-6 py-10 sm:py-16">
      <div className="my-auto flex w-full max-w-[560px] flex-col pb-[6vh]">
        <div className="mb-10 flex h-8 items-center gap-2">
          {back ? (
            <button aria-label="Back" onClick={back} className="-ms-2 grid size-8 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground">
              <ArrowLeftIcon className="size-4" />
            </button>
          ) : (
            <Mark className="size-5" />
          )}
          <span className="flex-1" />
          <div className="flex gap-1.5" aria-label={`Step ${step + 1} of ${total + 1}`}>
            {Array.from({ length: total + 1 }, (_, i) => (
              <span key={i} className={cn("h-1.5 rounded-full transition-all duration-300 ease-[var(--ease-out)]", i === step ? "w-6 bg-foreground" : i < step ? "w-1.5 bg-foreground/50" : "w-1.5 bg-foreground/15")} />
            ))}
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}

function Page({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  return (
    <section key={title} className="flex animate-rise flex-col gap-7">
      <header className="flex flex-col gap-2.5">
        <h1 className="text-balance font-semibold text-[28px] leading-[1.15] tracking-[-0.025em]">{title}</h1>
        <p className="text-pretty text-[15px] text-muted-foreground leading-relaxed">{lead}</p>
      </header>
      {children}
    </section>
  );
}

const Footer = ({ children }: { children: ReactNode }) => <div className="mt-2 flex justify-end gap-2">{children}</div>;

function Choice({ icon, title, body, badge, selected, onClick }: { icon: ReactNode; title: string; body: string; badge?: string; selected: boolean; onClick(): void }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={selected}
      className={cn(
        "group relative flex flex-col items-start gap-3 rounded-2xl border bg-card p-5 text-start shadow-[0_1px_2px_rgb(0_0_0/0.04)] transition-[border-color,box-shadow,transform] duration-200 hover:border-foreground/20 active:scale-[0.99]",
        selected && "border-brand shadow-[0_0_0_3px_color-mix(in_oklab,var(--brand)_18%,transparent)] hover:border-brand",
      )}
    >
      <span className="flex items-center gap-2.5">
        <span className={cn("grid size-10 place-items-center rounded-xl transition-colors [&_svg]:size-5", selected ? "bg-brand text-white" : "bg-muted text-muted-foreground")}>{icon}</span>
        {badge && <span className="rounded-full bg-brand/10 px-2 py-0.5 font-medium text-[11px] text-brand">{badge}</span>}
      </span>
      <span className="font-semibold text-[15px]">{title}</span>
      <span className="text-[13.5px] text-muted-foreground leading-relaxed">{body}</span>
      <span className={cn("absolute end-4 top-4 grid size-5 place-items-center rounded-full border transition-all", selected ? "border-brand bg-brand text-white" : "bg-background")}>
        {selected && <CheckIcon className="size-3 animate-pop" strokeWidth={3} />}
      </span>
    </button>
  );
}

/** Every platform the backend can capture, each with its switch. Turning one on asks the browser for its sites in the same click. */
export function Platforms({ status }: { status: Status }) {
  if (!status.catalog.length)
    return (
      <div className="rounded-2xl border border-dashed px-5 py-8 text-center text-[13.5px] text-muted-foreground">
        None of your Bookmarkio plugins can capture from the browser yet. You can still save any page or link.
      </div>
    );
  return (
    <ul className="divide-y overflow-hidden rounded-2xl border bg-card shadow-[0_1px_2px_rgb(0_0_0/0.04)]">
      {status.catalog.map((p) => <PlatformRow key={p.id} plugin={p} status={status} />)}
    </ul>
  );
}

export function PlatformRow({ plugin, status }: { plugin: CatalogPlugin; status: Status }) {
  const on = !!status.capture.plugins[plugin.id]?.on;
  const [denied, setDenied] = useState(false);
  const site = siteOf(plugin.matches);
  const warn = on && status.missingSites.includes(plugin.id);
  return (
    <li className="flex items-center gap-3.5 px-4 py-3.5">
      <PlatformMark id={plugin.id} name={plugin.name} site={plugin.matches[0]} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 font-medium text-[14px]">
          {plugin.name}
          {site && <span className="font-normal text-[12.5px] text-muted-foreground">{site}</span>}
        </div>
        <div className={cn("text-[13px] text-muted-foreground", (denied || warn) && "text-warning-foreground")}>
          {denied
            ? `${site ?? "The site"} wasn't allowed, so ${plugin.name} stays off`
            : warn
              ? `Allow ${site ?? "its site"} to start`
              : listOf(plugin.feeds.map((f) => f.name))}
        </div>
      </div>
      {status.needsUpdate.includes(plugin.id) ? (
        <span className="text-[12.5px] text-muted-foreground">Needs a newer extension</span>
      ) : (
        <Switch
          label={`Capture ${plugin.name}`}
          checked={on && !warn}
          onChange={(next) => {
            setDenied(false);
            if (next) void turnOn(plugin, status.capture).then((ok) => setDenied(!ok));
            else void turnOff(plugin);
          }}
        />
      )}
    </li>
  );
}

function Done({ status, mode, onExit }: { status: Status; mode: "saver" | "capture"; onExit(): void }) {
  const on = status.catalog.filter((p) => status.capture.plugins[p.id]?.on);
  const hints = on.flatMap((p) => (p.backfill ?? []).map((b) => ({ plugin: p, ...b })));
  const capturing = mode === "capture" && status.userScripts === "on" && on.length > 0;
  return (
    <section className="flex animate-rise flex-col gap-7">
      <span className="grid size-12 animate-pop place-items-center rounded-2xl bg-success text-white shadow-[0_6px_20px_-6px_var(--success)]">
        <CheckIcon className="size-6" strokeWidth={3} />
      </span>
      <header className="flex flex-col gap-2.5">
        <h1 className="font-semibold text-[28px] leading-[1.15] tracking-[-0.025em]">You're all set</h1>
        <p className="text-[15px] text-muted-foreground leading-relaxed">
          {capturing
            ? `Bookmarkio is now backing up what you save on ${listOf(on.map((p) => p.name))}. Pages you already have open start after a reload.`
            : mode === "capture"
              ? "Capture starts as soon as user scripts are allowed. The toolbar button will remind you."
              : "Bookmarkio is ready to save pages and links."}
        </p>
      </header>

      <ul className="flex flex-col gap-2.5">
        <Tip icon={<PinIcon />} title="Pin Bookmarkio to your toolbar">
          Click the puzzle piece next to the address bar, then the pin beside Bookmarkio. Or press <Kbd>Alt</Kbd> <Kbd>Shift</Kbd> <Kbd>B</Kbd> on any page.
        </Tip>
        <Tip icon={<MousePointerClickIcon />} title="Right-click to save">
          Right-click a link to save it, or select text to save it as a highlight.
        </Tip>
        {capturing && hints.map((h) => (
          <Tip key={h.url} icon={<PlatformMark id={h.plugin.id} name={h.plugin.name} site={h.plugin.matches[0]} className="size-5 rounded-md border-0 shadow-none [&_svg]:size-3.5" />} title={`Back up older ${h.plugin.name} ${h.plugin.feeds.find((f) => f.id === h.feed)?.name.toLowerCase() ?? "saves"}`}>
            {h.hint ?? "Open this page once and scroll to the end."}{" "}
            <a href={h.url} target="_blank" rel="noreferrer" className="font-medium text-brand hover:underline">Open it</a>
          </Tip>
        ))}
        {mode === "capture" && (
          <Tip icon={<ShieldCheckIcon />} title="What leaves your browser">
            Only the posts you save, unsave, and which account you're signed in as. Everything goes to your own Bookmarkio, and nowhere else.
          </Tip>
        )}
      </ul>

      <Footer>
        <Button size="lg" onClick={onExit}>Done</Button>
      </Footer>
    </section>
  );
}

function Tip({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3.5 rounded-2xl border bg-card px-4 py-3.5 shadow-[0_1px_2px_rgb(0_0_0/0.04)]">
      <span className="grid size-5 shrink-0 place-items-center pt-0.5 text-muted-foreground [&_svg]:size-[18px]">{icon}</span>
      <div className="text-[13.5px] text-muted-foreground leading-relaxed">
        <div className="font-medium text-[14px] text-foreground">{title}</div>
        {children}
      </div>
    </li>
  );
}
