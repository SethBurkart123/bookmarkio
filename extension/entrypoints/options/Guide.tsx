import { CheckIcon, CopyIcon, ExternalLinkIcon, LoaderCircleIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { allowUserScripts } from "../../lib/actions";
import { BROWSERS, chromeVersion, detectBrowser, openExtensionDetails, type BrowserId } from "../../lib/browsers";
import type { UserScripts } from "../../lib/capture";
import { Button, cn } from "../../components/ui";

/** Where Developer mode sits, for browsers before the per-extension switch. */
const DEV_MODE_SPOT: Partial<Record<BrowserId, string>> = { edge: "in the left sidebar" };

/**
 * The one step only the user can take: letting the browser run user scripts for Bookmarkio. Shows the steps for the
 * browser it detects, with a picker in case it guessed wrong. The background notices the change on its next status check.
 */
export function UserScriptsGuide({ state }: { state: UserScripts }) {
  const [id, setId] = useState<BrowserId>(detectBrowser);
  if (state === "on")
    return (
      <p className="flex animate-rise items-center gap-2 font-medium text-success-foreground">
        <CheckIcon className="size-4" strokeWidth={3} /> User scripts are on
      </p>
    );
  if (state === "unsupported") return <p className="text-muted-foreground">This browser is too old for user scripts. Update it to capture as you browse.</p>;
  if (id === "firefox")
    return <Button size="lg" onClick={() => void allowUserScripts()}>Allow user scripts</Button>;

  const name = BROWSERS[id].name;
  const version = chromeVersion();
  // Chrome 138 moved user scripts behind a per-extension switch; before that, Developer mode turned them on.
  const allowSwitch = (version ?? 138) >= 138;
  return (
    <div className="flex flex-col gap-6">
      <Picker id={id} onPick={setId} />
      <ol className="flex flex-col gap-6">
        <Step n={1} title={allowSwitch ? "Open Bookmarkio's details page" : `Open ${name}'s extensions page`}>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button onClick={() => void openExtensionDetails(id)}>Open <ExternalLinkIcon /></Button>
            <CopyAddress value={`${BROWSERS[id].scheme}://extensions/?id=${browser.runtime.id}`} />
          </div>
        </Step>
        <Step n={2} title={allowSwitch ? "Turn on Allow user scripts" : "Turn on Developer mode"}>
          {!allowSwitch && <p>It's {DEV_MODE_SPOT[id] ?? "at the top right"}.</p>}
          <SwitchPicture label={allowSwitch ? "Allow user scripts" : "Developer mode"} />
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
      <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted font-medium text-muted-foreground text-xs tabular-nums">{n}</span>
      <div className="min-w-0 flex-1 text-muted-foreground">
        <div className="font-medium text-foreground leading-6">{title}</div>
        {children}
      </div>
    </li>
  );
}

/** The switch they're looking for, flipping on once, so it's easy to spot on the real page. */
function SwitchPicture({ label }: { label: string }) {
  return (
    <div aria-hidden className="mt-3 flex max-w-xs items-center gap-3 rounded-xl border bg-card px-4 py-3">
      <span className="flex-1 text-foreground">{label}</span>
      <span className="inline-flex h-5 w-9 items-center rounded-full bg-foreground/15 p-0.5 [animation:switch-bg_500ms_800ms_ease-out_both]">
        <span className="size-4 rounded-full bg-white shadow-sm [animation:switch-knob_500ms_800ms_var(--ease-out)_both]" />
      </span>
      <style>{`
        @keyframes switch-bg { to { background: var(--brand) } }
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

function Picker({ id, onPick }: { id: BrowserId; onPick(next: BrowserId): void }) {
  const [open, setOpen] = useState(false);
  const name = BROWSERS[id].name;
  return (
    <div className="flex flex-col gap-2 text-muted-foreground">
      <p>
        Steps for {name}.{" "}
        <button onClick={() => setOpen(!open)} className="text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground">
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
