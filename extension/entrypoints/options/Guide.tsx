import { CheckIcon, CopyIcon, ExternalLinkIcon, LoaderCircleIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { allowUserScripts } from "../../lib/actions";
import { BROWSERS, openExtensionDetails, type BrowserId } from "../../lib/browsers";
import type { UserScripts } from "../../lib/capture";
import { Button, cn, LINK } from "../../components/ui";

/**
 * The one step only the user can take: letting the browser run user scripts for Bookmarkio. Shows the steps for the
 * browser picked above it (detected first, with the Picker in case that guessed wrong). The background notices the change on its next status check.
 */
export function UserScriptsGuide({ state, browser: id, resume }: { state: UserScripts; browser: BrowserId; resume: string }) {
  useRestartWhenAllowed(state, resume);
  if (state === "on")
    return (
      <p className="flex animate-rise items-center gap-2 font-medium text-success-foreground">
        <CheckIcon className="size-4" strokeWidth={3} /> User scripts are on
      </p>
    );
  if (id === "firefox")
    return <Button size="lg" onClick={() => void allowUserScripts()}>Allow user scripts</Button>;

  return (
    <div className="flex flex-col gap-6">
      <ol className="flex flex-col gap-6">
        <Step n={1} title="Open Bookmarkio's details page">
          <div className="mt-3 flex flex-wrap gap-2">
            <Button onClick={() => void openExtensionDetails(id)}>Open <ExternalLinkIcon /></Button>
            <CopyAddress value={`${BROWSERS[id].scheme}://extensions/?id=${browser.runtime.id}`} />
          </div>
        </Step>
        <Step n={2} title="On that page, turn on Allow user scripts">
          <SwitchPicture label="Allow user scripts" />
        </Step>
      </ol>
      <p className="flex items-center gap-3 text-muted-foreground">
        <span className="grid size-6 place-items-center"><LoaderCircleIcon className="size-4 animate-spin" /></span>
        Waiting for user scripts
      </p>
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted font-medium text-muted-foreground text-sm tabular-nums">{n}</span>
      <div className="min-w-0 flex-1 text-muted-foreground">
        <div className="font-medium text-foreground leading-6">{title}</div>
        {children}
      </div>
    </li>
  );
}

/**
 * A picture of the switch they're looking for, flipping on once, so it's easy to spot on the real page. Dashed and grey,
 * so it reads as a picture and not as a switch that does the step.
 */
function SwitchPicture({ label }: { label: string }) {
  return (
    <div aria-hidden className="pointer-events-none mt-3 flex max-w-xs items-center gap-3 rounded-xl border border-dashed px-4 py-3">
      <span className="flex-1">{label}</span>
      <span className="inline-flex h-5 w-9 items-center rounded-full bg-foreground/15 p-0.5 [animation:switch-bg_500ms_800ms_ease-out_both]">
        <span className="size-4 rounded-full bg-white shadow-sm [animation:switch-knob_500ms_800ms_var(--ease-out)_both]" />
      </span>
      <style>{`
        @keyframes switch-bg { to { background: var(--muted-foreground) } }
        @keyframes switch-knob { to { transform: translateX(16px) } }
      `}</style>
    </div>
  );
}

function CopyAddress({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="secondary"
      title="Paste into the address bar if the button doesn't open it"
      onClick={() => void navigator.clipboard.writeText(value).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))}
    >
      {copied ? <CheckIcon /> : <CopyIcon />} {copied ? "Copied" : "Copy address"}
    </Button>
  );
}

export function Picker({ id, onPick }: { id: BrowserId; onPick(next: BrowserId): void }) {
  const [open, setOpen] = useState(false);
  const name = BROWSERS[id].name;
  return (
    <div className="flex flex-col gap-2 text-muted-foreground">
      <p>
        Steps for {name}.{" "}
        <button onClick={() => setOpen(!open)} className={LINK}>
          Not {name}?
        </button>
      </p>
      {open && (
        <div className="flex animate-rise flex-wrap gap-2">
          {(Object.keys(BROWSERS) as BrowserId[]).filter((b) => b !== "firefox").map((b) => (
            <button
              key={b}
              onClick={() => (onPick(b), setOpen(false))}
              className={cn("h-7 rounded-lg border px-2.5 text-sm hover:bg-accent", b === id && "border-foreground/40 text-foreground")}
            >
              {BROWSERS[b].name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The background can't see user scripts turn on: its context started while they were off, and only a reload resets that.
 * So a fresh hidden page checks every few seconds, and once it sees them on while the background still doesn't, the
 * extension reloads and the background reopens this page at `resume`.
 */
function useRestartWhenAllowed(state: UserScripts, resume: string) {
  useEffect(() => {
    if (state !== "off") return;
    let seenOn = 0;
    const heard = (e: MessageEvent) => {
      if (e.origin !== location.origin || e.data?.bookmarkioUserScripts !== "on") return;
      // Twice in a row, so a background that notices on its own (Firefox, after the permission) gets the chance first.
      if (++seenOn < 2) return;
      void browser.storage.local.set({ resume }).then(() => browser.runtime.reload());
    };
    addEventListener("message", heard);
    const frame = document.createElement("iframe");
    frame.hidden = true;
    document.body.append(frame);
    const probe = () => (frame.src = browser.runtime.getURL("/probe.html"));
    probe();
    const timer = setInterval(probe, 2000);
    return () => {
      clearInterval(timer);
      removeEventListener("message", heard);
      frame.remove();
    };
  }, [state, resume]);
}
