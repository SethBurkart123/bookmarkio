import { ArrowLeftIcon, CheckIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { turnOff, turnOn } from "../../lib/actions";
import { updateCapture, type CatalogPlugin, type Status } from "../../lib/capture";
import { useStatus } from "../../lib/use-status";
import { Button, cn, Kbd, listOf, Mark, PlatformMark, siteOf, Switch } from "../../components/ui";
import { Connect } from "./Connect";
import { UserScriptsGuide } from "./Guide";

type Step = "connect" | "choose" | "platforms" | "scripts" | "done";

/** First run: connect, choose between the plain saver and passive capture, pick sites, allow user scripts. */
export function Welcome({ onExit }: { onExit(): void }) {
  const [status, reload] = useStatus(1000);
  const [step, setStep] = useState<Step>("connect");
  const [capture, setCapture] = useState<boolean>();
  if (!status) return null;

  const steps: Step[] = capture === false ? ["connect", "choose", "done"] : ["connect", "choose", "platforms", "scripts", "done"];
  const index = steps.indexOf(step);
  const next = () => setStep(steps[index + 1]!);
  const names = listOf(status.catalog.map((p) => p.name));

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
          <Page title="Connect to Bookmarkio">
            <Connect status={status} onConnected={reload} />
            <Footer><Button size="lg" disabled={status.connection !== "ok"} onClick={next}>Continue</Button></Footer>
          </Page>
        )}

        {step === "choose" && (
          <Page title="Back up what you save as you browse?" lead={`What you save on ${names || "supported sites"} goes to Bookmarkio as you save it. Nothing else leaves your browser.`}>
            <div className="grid gap-3">
              <Choice selected={capture === true} onClick={() => setCapture(true)}>Yes, back up what I save</Choice>
              <Choice selected={capture === false} onClick={() => setCapture(false)}>No, only save pages and links</Choice>
            </div>
            <Footer>
              <Button size="lg" disabled={capture === undefined} onClick={async () => {
                await updateCapture((c) => ({ ...c, on: !!capture }));
                if (!capture) await browser.storage.local.set({ setupDone: true });
                next();
              }}>
                Continue
              </Button>
            </Footer>
          </Page>
        )}

        {step === "platforms" && (
          <Page title="Which sites?" lead="Your browser asks once for each site.">
            <Platforms status={status} />
            <Footer><Button size="lg" disabled={!Object.values(status.capture.plugins).some((p) => p.on)} onClick={next}>Continue</Button></Footer>
          </Page>
        )}

        {step === "scripts" && (
          <Page title="Allow user scripts" lead="Capture runs as a user script, the way Tampermonkey does. Browsers keep these off until you allow them.">
            <UserScriptsGuide state={status.userScripts} />
            <Footer>
              <Button size="lg" variant={status.userScripts === "on" ? "primary" : "ghost"} onClick={async () => {
                await browser.storage.local.set({ setupDone: true });
                next();
              }}>
                {status.userScripts === "on" ? "Continue" : "Later"}
              </Button>
            </Footer>
          </Page>
        )}

        {step === "done" && <Done status={status} capture={!!capture} onExit={onExit} />}
      </div>
    </div>
  );
}

function Page({ title, lead, children }: { title: string; lead?: string; children: ReactNode }) {
  return (
    <section key={title} className="flex animate-rise flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className="font-semibold text-xl">{title}</h1>
        {lead && <p className="text-muted-foreground">{lead}</p>}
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
      <span className={cn("grid size-4 place-items-center rounded-full border transition-colors", selected && "border-brand bg-brand text-white")}>
        {selected && <CheckIcon className="size-2.5 animate-pop" strokeWidth={4} />}
      </span>
      {children}
    </button>
  );
}

/** Every platform the backend can capture, each with its switch. Turning one on asks the browser for its sites in the same click. */
export function Platforms({ status }: { status: Status }) {
  if (!status.catalog.length) return <p className="text-muted-foreground">None of your plugins can capture from the browser yet.</p>;
  return (
    <ul className="divide-y overflow-hidden rounded-xl border bg-card">
      {status.catalog.map((p) => <PlatformRow key={p.id} plugin={p} status={status} />)}
    </ul>
  );
}

export function PlatformRow({ plugin, status }: { plugin: CatalogPlugin; status: Status }) {
  const on = !!status.capture.plugins[plugin.id]?.on;
  const [denied, setDenied] = useState(false);
  const blocked = on && status.missingSites.includes(plugin.id);
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <PlatformMark plugin={plugin} />
      <div className="min-w-0 flex-1">
        <div className="font-medium">{plugin.name}</div>
        <div className={cn("truncate text-muted-foreground text-sm", (denied || blocked) && "text-warning-foreground")}>
          {denied ? `${siteOf(plugin)} wasn't allowed` : blocked ? `Allow ${siteOf(plugin)} to start` : listOf(plugin.feeds.map((f) => f.name))}
        </div>
      </div>
      {status.needsUpdate.includes(plugin.id) ? (
        <span className="text-muted-foreground text-sm">Update the extension</span>
      ) : (
        <Switch
          label={`Back up ${plugin.name}`}
          checked={on && !blocked}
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

function Done({ status, capture, onExit }: { status: Status; capture: boolean; onExit(): void }) {
  const on = status.catalog.filter((p) => status.capture.plugins[p.id]?.on);
  const running = capture && status.userScripts === "on" && on.length > 0;
  const backfill = running ? on.flatMap((p) => (p.backfill ?? []).map((b) => ({ ...b, plugin: p }))) : [];
  return (
    <Page
      title="You're all set"
      lead={running ? `Bookmarkio is backing up ${listOf(on.map((p) => p.name))}. Tabs already open start after a reload.` : capture ? "Capture starts once user scripts are allowed." : undefined}
    >
      <ul className="divide-y rounded-xl border bg-card text-muted-foreground">
        <li className="px-4 py-3">
          <div className="font-medium text-foreground">Pin Bookmarkio to the toolbar</div>
          Or press <Kbd>Alt</Kbd> <Kbd>Shift</Kbd> <Kbd>B</Kbd> on any page.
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
      </ul>
      <Footer><Button size="lg" onClick={onExit}>Done</Button></Footer>
    </Page>
  );
}
