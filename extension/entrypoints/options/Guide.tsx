import { CheckIcon, ChevronDownIcon, CopyIcon, ExternalLinkIcon, PuzzleIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { allowUserScripts } from "../../lib/actions";
import { BROWSERS, detectBrowser, openExtensionDetails, usesAllowSwitch, withPage, type BrowserId, type BrowserInfo } from "../../lib/browsers";
import type { UserScripts } from "../../lib/capture";
import { ask } from "../../lib/messages";
import { Button, cn } from "../../components/ui";

export function useBrowser() {
  const [info, setInfo] = useState<BrowserInfo>();
  useEffect(() => void detectBrowser().then(setInfo), []);
  return [info, setInfo] as const;
}

/** Where Developer mode sits, for browsers before the per-extension switch. */
const DEV_MODE_SPOT: Partial<Record<BrowserId, string>> = { edge: "in the left sidebar", opera: "at the top right" };

/**
 * The one step only the user can take: letting the browser run user scripts for Bookmarkio. Shows the steps for the browser
 * it detects (with a picker in case it guessed wrong) and notices on its own once they're done.
 */
export function UserScriptsGuide({ state, onReady }: { state: UserScripts; onReady?(): void }) {
  const [info, setInfo] = useBrowser();
  const was = useRef(state);
  useEffect(() => {
    if (state === "on" && was.current !== "on") {
      void ask({ type: "refresh" });
      onReady?.();
    }
    was.current = state;
  }, [state]);

  if (!info) return <div className="h-40" />;
  if (state === "on") return <Ready />;

  const firefox = info.id === "firefox";
  const page = `${info.extensionsPage ?? "chrome://extensions"}/?id=${browser.runtime.id}`;
  const switchStyle = usesAllowSwitch(info);

  return (
    <div className="flex flex-col gap-5">
      {firefox ? (
        <ol className="flex flex-col gap-4">
          <Step n={1} title="Let Bookmarkio run user scripts">
            <p>Firefox asks once. User scripts are how Bookmarkio reads what you save, only on the sites you turn on.</p>
            <Button className="mt-3" variant="brand" onClick={() => void allowUserScripts().then((ok) => ok && void ask({ type: "refresh" }))}>
              Allow user scripts
            </Button>
          </Step>
        </ol>
      ) : (
        <ol className="flex flex-col gap-4">
          <Step n={1} title={switchStyle ? "Open Bookmarkio's details page" : `Open ${info.name}'s extensions page`}>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <Button variant="brand" onClick={() => void openExtensionDetails(info)}>
                Open {switchStyle ? "extension details" : "extensions"} <ExternalLinkIcon />
              </Button>
              <CopyAddress value={page} />
            </div>
          </Step>
          {switchStyle ? (
            <Step n={2} title={<>Turn on <q className="font-semibold not-italic">Allow user scripts</q></>}>
              <p>It's a little way down the page, under the site access settings.</p>
              <SwitchPicture />
            </Step>
          ) : (
            <Step n={2} title={<>Turn on <q className="font-semibold not-italic">Developer mode</q></>}>
              <p>The switch is {DEV_MODE_SPOT[info.id] ?? "at the top right of the page"}. {info.name} {info.version} lets user scripts run while it's on.</p>
              <SwitchPicture label="Developer mode" />
            </Step>
          )}
          <Step n={3} title="Come back to this tab">
            <p>There's nothing to press here. This page notices as soon as it's on.</p>
          </Step>
        </ol>
      )}

      <div className="flex items-center gap-2.5 rounded-xl border border-dashed px-3.5 py-2.5 text-[13px] text-muted-foreground">
        <span className="relative flex size-2.5">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-brand/50" />
          <span className="relative inline-flex size-2.5 rounded-full bg-brand" />
        </span>
        {state === "unsupported" ? `This version of ${info.name} has no user scripts. Update it to capture as you browse.` : "Waiting for user scripts to be allowed…"}
      </div>

      <BrowserPicker info={info} onPick={setInfo} />
    </div>
  );
}

function Ready() {
  return (
    <div className="flex animate-rise items-center gap-3 rounded-xl bg-success/10 px-4 py-3.5">
      <span className="grid size-8 animate-pop place-items-center rounded-full bg-success text-white"><CheckIcon className="size-4" strokeWidth={3} /></span>
      <div>
        <div className="font-medium">User scripts are on</div>
        <div className="text-[13px] text-muted-foreground">Bookmarkio can capture on the sites you've turned on.</div>
      </div>
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: React.ReactNode; children?: React.ReactNode }) {
  return (
    <li className="flex gap-3.5">
      <span className="mt-px grid size-6 shrink-0 place-items-center rounded-full border bg-card font-semibold text-[12px] text-muted-foreground tabular-nums shadow-[0_1px_1px_rgb(0_0_0/0.04)]">{n}</span>
      <div className="min-w-0 flex-1 text-[13.5px] text-muted-foreground leading-relaxed">
        <div className="font-medium text-[14px] text-foreground leading-6">{title}</div>
        {children}
      </div>
    </li>
  );
}

/** A drawing of the switch they're looking for, flipping on, so it's easy to spot on the real page. */
function SwitchPicture({ label = "Allow user scripts" }: { label?: string }) {
  return (
    <div className="mt-3 flex max-w-sm items-center gap-3 rounded-xl border bg-card px-3.5 py-3 shadow-[0_1px_2px_rgb(0_0_0/0.04)]" aria-hidden>
      <PuzzleIcon className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="font-medium text-[13px] text-foreground">{label}</div>
        <div className="h-1.5 w-3/4 rounded-full bg-foreground/8" />
      </div>
      <span className="relative inline-flex h-[18px] w-8 items-center rounded-full bg-foreground/15 p-0.5 [animation:switch-bg_2.4s_ease-in-out_infinite]">
        <span className="size-3.5 rounded-full bg-white shadow [animation:switch-knob_2.4s_var(--ease-out)_infinite]" />
      </span>
      <style>{`
        @keyframes switch-bg { 0%, 35% { background: color-mix(in oklab, var(--foreground) 15%, transparent) } 50%, 100% { background: var(--brand) } }
        @keyframes switch-knob { 0%, 35% { transform: none } 50%, 100% { transform: translateX(14px) } }
      `}</style>
    </div>
  );
}

function CopyAddress({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => void navigator.clipboard.writeText(value).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)))}
      title="Browsers don't let pages link to their settings, so you can paste this into the address bar instead"
      className="inline-flex h-9 max-w-full items-center gap-2 rounded-[10px] border border-dashed px-3 font-mono text-[12px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      <span className="truncate">{value.replace(/\?id=.*/, "")}</span>
      {copied ? <CheckIcon className="size-3.5 shrink-0 text-success" /> : <CopyIcon className="size-3.5 shrink-0" />}
    </button>
  );
}

function BrowserPicker({ info, onPick }: { info: BrowserInfo; onPick(next: BrowserInfo): void }) {
  const [open, setOpen] = useState(false);
  const ids = (Object.keys(BROWSERS) as BrowserId[]).filter((id) => id !== "chromium" && id !== "firefox");
  if (import.meta.env.FIREFOX) return null;
  return (
    <div className="text-[13px] text-muted-foreground">
      <button onClick={() => setOpen(!open)} className="inline-flex items-center gap-1 hover:text-foreground">
        Steps for {info.id === "chromium" ? "a Chromium browser" : info.name}{info.version ? ` ${info.version}` : ""}. Not your browser?
        <ChevronDownIcon className={cn("size-3.5 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="mt-2 flex animate-rise flex-wrap gap-1.5">
          {ids.map((id) => (
            <button
              key={id}
              onClick={() => {
                onPick(withPage({ ...info, id }));
                setOpen(false);
              }}
              className={cn("h-7 rounded-full border px-3 text-[12.5px] transition-colors hover:bg-accent", id === info.id && "border-brand bg-brand/8 text-foreground")}
            >
              {BROWSERS[id].name}
            </button>
          ))}
          {info.version && info.version < 138 && <span className="self-center text-[12px]">Showing the Developer mode steps for version {info.version}.</span>}
        </div>
      )}
    </div>
  );
}
