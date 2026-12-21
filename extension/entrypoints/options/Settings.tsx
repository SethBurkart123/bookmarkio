import { useEffect, useState } from "react";
import { ago } from "../../../ui/api";
import { isOn, updateCapture, type Status } from "../../lib/capture";
import { ask } from "../../lib/messages";
import { useStatus } from "../../lib/use-status";
import { Button, Card, Mark, Switch } from "../../components/ui";
import { Connect } from "./Connect";
import { Picker, UserScriptsGuide } from "./Guide";
import { detectBrowser, type BrowserId } from "../../lib/browsers";
import { CAPTURE_LEAD, PlatformRow } from "./Platforms";

export function Settings({ focus, onSetup }: { focus?: "scripts"; onSetup(): void }) {
  const [status, reload] = useStatus(1500);
  const picked = useState<BrowserId>(detectBrowser);
  useEffect(() => {
    if (focus && status) document.getElementById(focus)?.scrollIntoView({ block: "center" });
  }, [focus, !!status]);
  if (!status) return null;
  const anyOn = status.catalog.some((p) => isOn(status.capture, p.id));

  return (
    <div className="flex min-h-screen justify-center px-6 py-16">
      <main className="flex w-full max-w-[560px] flex-col gap-6">
        <header className="flex items-center gap-2">
          <Mark />
          <h1 className="flex-1 font-semibold text-xl">Bookmarkio</h1>
          <Button variant="ghost" className="-me-3" onClick={onSetup}>Run setup again</Button>
        </header>

        <Card><li className="p-4"><Connect status={status} onConnected={reload} /></li></Card>

        {status.catalog.length > 0 && (
          <Card>
            <li className="flex flex-col gap-1 p-4">
              <span className="font-medium">Back up what you save as you browse</span>
              <span className="text-muted-foreground">
                {status.userScripts === "unsupported" ? "This browser is too old for it. Saving pages still works." : CAPTURE_LEAD}
              </span>
            </li>
            {status.userScripts !== "unsupported" && status.catalog.map((p) => <PlatformRow key={p.id} plugin={p} status={status} />)}
            {anyOn && status.userScripts === "off" && (
              <li id="scripts" className="flex animate-rise flex-col gap-6 bg-muted p-4">
                <div className="flex flex-col gap-2">
                  <div className="font-medium">Allow user scripts to start backing up</div>
                  {picked[0] !== "firefox" && <Picker id={picked[0]} onPick={picked[1]} />}
                </div>
                <UserScriptsGuide state={status.userScripts} browser={picked[0]} resume="" />
              </li>
            )}
            {anyOn && <Activity status={status} />}
            {anyOn && (
              <li className="flex items-center gap-4 px-4 py-3">
                <span className="flex-1 font-medium">Show capture debug overlay</span>
                <Switch label="Show capture debug overlay" checked={!!status.capture.debug} onChange={(debug) => void updateCapture((c) => ({ ...c, debug }))} />
              </li>
            )}
          </Card>
        )}
      </main>
    </div>
  );
}

function Activity({ status }: { status: Status }) {
  const [busy, setBusy] = useState(false);
  const sent = status.sent
    ? `${status.sent.toLocaleString()} ${status.sent === 1 ? "save" : "saves"} sent${status.lastSentAt ? `, last ${ago(status.lastSentAt)}` : ""}`
    : "Nothing sent yet";
  const paused = status.capture.paused;
  return (
    <li className="flex items-center gap-4 px-4 py-3 text-muted-foreground text-sm">
      <span className="flex-1">
        {paused && "Paused, "}
        {paused ? sent.charAt(0).toLowerCase() + sent.slice(1) : sent}
        {status.queued > 0 && `, ${status.queued.toLocaleString()} waiting to send${status.connection !== "ok" ? " until Bookmarkio is reachable" : ""}`}
        {status.lastError && <span className="block text-warning-foreground">{status.lastError}</span>}
      </span>
      {paused ? (
        <Button size="sm" variant="secondary" onClick={() => void updateCapture((c) => ({ ...c, paused: false }))}>Resume</Button>
      ) : status.queued > 0 && status.connection === "ok" && <Button size="sm" variant="secondary" busy={busy} onClick={() => (setBusy(true), void ask({ type: "flush" }).finally(() => setBusy(false)))}>Send now</Button>}
    </li>
  );
}
