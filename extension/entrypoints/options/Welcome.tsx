import { ArrowLeftIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { isOn, updateCapture, type Status } from "../../lib/capture";
import { useStatus } from "../../lib/use-status";
import { Button, Card, cn, Kbd, listOf, Mark } from "../../components/ui";
import { detectBrowser, type BrowserId } from "../../lib/browsers";
import { Connect, connectTitle, PAIR_HINT } from "./Connect";
import { Picker, UserScriptsGuide } from "./Guide";
import { CAPTURE_LEAD, PlatformRow } from "./Platforms";

type Step = "connect" | "capture" | "scripts" | "done";

/**
 * First run: connect to the user's Bookmarkio, then, if its plugins can back up as you browse, switch on the ones wanted
 * and allow user scripts. Which platforms exist is the backend's to say, so nothing is named before it answers.
 */
export function Welcome({ done, onExit }: { done?: boolean; onExit(): void }) {
  const [status, reload] = useStatus(1000);
  // Back from the reload that allowing user scripts takes, which happens only on the way to backing up.
  const [step, setStep] = useState<Step>(done ? "done" : "connect");
  const picked = useState<BrowserId>(detectBrowser);
  if (!status) return null;

  // With no plugin that can capture, or a browser too old for user scripts, setup is only connecting. Not tied to the
  // connection, so a blip partway through doesn't reshape the steps; the connect step waits for it anyway.
  const capturable = status.catalog.length > 0 && status.userScripts !== "unsupported";
  const anyOn = status.catalog.some((p) => isOn(status.capture, p.id));
  // Allowing user scripts is skipped when nothing is switched on, but still counted so the dots don't change as switches do.
  const steps: Step[] = capturable ? ["connect", "capture", "scripts", "done"] : ["connect", "done"];
  const index = steps.indexOf(step);
  const next = () => setStep(steps[index + 1]!);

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
          <div className={cn("flex gap-1", status.connection !== "ok" && "invisible")} aria-label={`Step ${index + 1} of ${steps.length}`}>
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

        {step === "capture" && (
          <Page title="Back up what you save as you browse?" lead={CAPTURE_LEAD}>
            <Card>{status.catalog.map((p) => <PlatformRow key={p.id} plugin={p} status={status} />)}</Card>
            <Footer>
              <Button size="lg" variant={anyOn ? "primary" : "ghost"} className={cn(!anyOn && "-me-4")} onClick={async () => {
                // Each one left off counts as decided, so the popup doesn't offer it again.
                const c = await updateCapture((c) => ({ ...c, plugins: { ...c.plugins, ...Object.fromEntries(status.catalog.map((p) => [p.id, { on: isOn(c, p.id) }])) } }));
                setStep(status.catalog.some((p) => isOn(c, p.id)) ? "scripts" : "done");
              }}>
                {anyOn ? "Continue" : "Skip"}
              </Button>
            </Footer>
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

        {step === "done" && <Done status={status} onScripts={() => setStep("scripts")} onExit={onExit} />}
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

function Done({ status, onScripts, onExit }: { status: Status; onScripts(): void; onExit(): void }) {
  const on = status.catalog.filter((p) => isOn(status.capture, p.id));
  const capture = on.length > 0 && status.userScripts !== "unsupported";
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
          : capture && !waiting ? "Backing up hasn't started yet. Settings shows what it still needs." : undefined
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
