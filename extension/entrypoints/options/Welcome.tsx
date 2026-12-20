import { ArrowLeftIcon, CheckIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { updateCapture, type Status } from "../../lib/capture";
import { useStatus } from "../../lib/use-status";
import { Button, Card, cn, Kbd, listOf, Mark } from "../../components/ui";
import { detectBrowser, type BrowserId } from "../../lib/browsers";
import { Connect, connectTitle, PAIR_HINT } from "./Connect";
import { Picker, UserScriptsGuide } from "./Guide";
import { PlatformRow } from "./Platforms";

type Step = "connect" | "choose" | "platforms" | "scripts" | "done";

/** First run: connect, choose between the plain saver and passive capture, pick sites, allow user scripts. */
export function Welcome({ done, onExit }: { done?: boolean; onExit(): void }) {
  const [status, reload] = useStatus(1000);
  // Back from the reload that allowing user scripts takes, which happens only on the way to backing up.
  const [step, setStep] = useState<Step>(done ? "done" : "connect");
  const [capture, setCapture] = useState<boolean | undefined>(done || undefined);
  const picked = useState<BrowserId>(detectBrowser);
  if (!status) return null;

  // With no plugin that can capture, or a browser too old for user scripts, setup is only connecting.
  const capturable = status.catalog.length > 0 && status.userScripts !== "unsupported";
  const steps: Step[] = !capturable ? ["connect", "done"] : capture === false ? ["connect", "choose", "done"] : ["connect", "choose", "platforms", "scripts", "done"];
  const index = steps.indexOf(step);
  const next = () => setStep(steps[index + 1]!);
  const names = status.catalog.length > 3
    ? `${status.catalog.slice(0, 3).map((p) => p.name).join(", ")} and ${status.catalog.length - 3} more`
    : listOf(status.catalog.map((p) => p.name));

  return (
    <div className="flex min-h-screen justify-center px-6 py-16">
      <div className="flex w-full max-w-[480px] flex-col gap-8">
        <div className="flex h-8 items-center justify-between">
          {index > 0 && step !== "done" ? (
            <button aria-label="Back" onClick={() => setStep(steps[index - 1]!)} className="-ms-2 grid size-8 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground">
              <ArrowLeftIcon className="size-4" />
            </button>
          ) : (
            <Mark />
          )}
          <div className="flex gap-1" aria-label={`Step ${index + 1} of ${steps.length}`}>
            {steps.map((s, i) => (
              <span key={s} className={cn("h-1 rounded-full transition-all duration-300", i === index ? "w-4 bg-foreground" : "w-1 bg-foreground/20")} />
            ))}
          </div>
        </div>

        {step === "connect" && (
          <Page title={connectTitle(status)} lead={status.connection === "unpaired" ? PAIR_HINT : undefined}>
            <Connect status={status} onConnected={reload} titled={false} />
            <Footer>
              <Button size="lg" disabled={status.connection !== "ok"} onClick={next}>Continue</Button>
            </Footer>
          </Page>
        )}

        {step === "choose" && (
          <Page title="Back up what you save as you browse?" lead={`What you save or unsave on ${names}, and which account you're signed in as there, goes to your Bookmarkio as it happens. Nothing else leaves your browser.`}>
            <div className="grid gap-3">
              <Choice selected={capture === true} onClick={() => setCapture(true)}>Yes</Choice>
              <Choice selected={capture === false} onClick={() => setCapture(false)}>No, just pages and links</Choice>
            </div>
            <Footer>
              <Button size="lg" disabled={capture === undefined} onClick={async () => {
                await updateCapture((c) => ({ ...c, on: !!capture }));
                next();
              }}>
                Continue
              </Button>
            </Footer>
          </Page>
        )}

        {step === "platforms" && (
          <Page title="Which sites?" lead="Your browser asks once for each site.">
            <Card>{status.catalog.map((p) => <PlatformRow key={p.id} plugin={p} status={status} />)}</Card>
            <Footer><Button size="lg" disabled={!Object.values(status.capture.plugins).some((p) => p.on)} onClick={next}>Continue</Button></Footer>
          </Page>
        )}

        {step === "scripts" && (
          <Page title="Allow user scripts to start backing up" lead={status.userScripts === "off" && picked[0] !== "firefox" && <Picker id={picked[0]} onPick={picked[1]} />}>
            <UserScriptsGuide state={status.userScripts} browser={picked[0]} resume="welcome-done" />
            <Footer>
              <Button size="lg" variant={status.userScripts === "on" ? "primary" : "ghost"} className={cn(status.userScripts !== "on" && "-me-4")} onClick={next}>
                {status.userScripts === "on" ? "Continue" : "Later"}
              </Button>
            </Footer>
          </Page>
        )}

        {step === "done" && <Done status={status} capture={capturable && !!capture} onScripts={() => setStep("scripts")} onExit={onExit} />}
      </div>
    </div>
  );
}

function Page({ title, lead, children }: { title: string; lead?: ReactNode; children: ReactNode }) {
  return (
    <section key={title} className="flex animate-rise flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className="font-semibold text-xl">{title}</h1>
        {lead && <div className="text-muted-foreground">{lead}</div>}
      </header>
      {children}
    </section>
  );
}

const Footer = ({ children }: { children: ReactNode }) => <div className="flex justify-end">{children}</div>;

function Choice({ selected, onClick, children }: { selected: boolean; onClick(): void; children: ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={selected}
      className={cn("flex h-12 items-center gap-3 rounded-xl border bg-card px-4 text-start font-medium transition-[border-color,box-shadow] hover:border-foreground/20", selected && "border-brand ring-3 ring-brand/15 hover:border-brand")}
    >
      <span className={cn("grid size-4 place-items-center rounded-full border border-foreground/25 transition-colors", selected && "border-brand bg-brand text-white")}>
        {selected && <CheckIcon className="size-2.5 animate-pop" strokeWidth={4} />}
      </span>
      {children}
    </button>
  );
}

function Done({ status, capture, onScripts, onExit }: { status: Status; capture: boolean; onScripts(): void; onExit(): void }) {
  const on = status.catalog.filter((p) => status.capture.plugins[p.id]?.on);
  const waiting = capture && status.userScripts === "off";
  // Only plugins actually registered; one still missing a site permission or an update shows that in Settings.
  const live = on.filter((p) => status.running.includes(p.id));
  const running = capture && !waiting && live.length > 0;
  const backfill = running ? live.flatMap((p) => (p.backfill ?? []).map((b) => ({ ...b, plugin: p }))) : [];
  const shortcut = useShortcut();
  // Every way through setup ends here.
  useEffect(() => void browser.storage.local.set({ setupDone: true }), []);
  return (
    <Page
      title={waiting ? "Saving is ready" : "You're all set"}
      lead={
        running && status.capture.paused
          ? "Backing up is paused until you resume it in settings."
          : running ? `Bookmarkio is backing up ${listOf(live.map((p) => p.name))}. Tabs already open start after a reload.`
          : capture && !waiting && on.length ? "Backing up hasn't started yet. Settings shows what it still needs." : undefined
      }
    >
      <Card className="text-muted-foreground">
        {waiting && (
          <li className="flex items-center gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground">Allow user scripts</div>
              Backing up starts once they're on.
            </div>
            <Button variant="secondary" onClick={onScripts}>Allow</Button>
          </li>
        )}
        <li className="px-4 py-3">
          <div className="font-medium text-foreground">Pin Bookmarkio to the toolbar</div>
          {shortcut && <>Or press <span className="inline-flex gap-1">{shortcut.map((k) => <Kbd key={k}>{k}</Kbd>)}</span> on any page.</>}
        </li>
        <li className="px-4 py-3">
          <div className="font-medium text-foreground">Right-click to save</div>
          A link, the page, or selected text as a highlight.
        </li>
        {backfill.map((b) => (
          <li key={b.url} className="flex items-center gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground">Back up older {b.plugin.name} {b.plugin.feeds.find((f) => f.id === b.feed)?.name.toLowerCase()}</div>
              {b.hint}
            </div>
            <Button variant="secondary" onClick={() => void browser.tabs.create({ url: b.url })}>Open</Button>
          </li>
        ))}
      </Card>
      <Footer><Button size="lg" onClick={onExit}>Done</Button></Footer>
    </Page>
  );
}

/** The toolbar shortcut as the browser has it (the user can change or clear it), split into keys. */
function useShortcut() {
  const [keys, setKeys] = useState<string[]>();
  useEffect(() => {
    void browser.commands.getAll().then((all) => {
      const set = all.find((c) => c.name === "_execute_action")?.shortcut;
      setKeys(set ? set.split(/\+|(?<=[⌥⇧⌘⌃])(?=.)/u).filter(Boolean) : undefined);
    });
  }, []);
  return keys;
}
