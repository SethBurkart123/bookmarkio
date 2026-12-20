import { useEffect, useState, type ReactNode } from "react";
import { ago } from "../../../ui/api";
import { updateCapture, type Status } from "../../lib/capture";
import { ask } from "../../lib/messages";
import { useStatus } from "../../lib/use-status";
import { Button, Card, Mark, Switch } from "../../components/ui";
import { Connect } from "./Connect";
import { Picker, UserScriptsGuide } from "./Guide";
import { detectBrowser, type BrowserId } from "../../lib/browsers";
import { PlatformRow } from "./Platforms";

export function Settings({ focus, onSetup }: { focus?: "scripts"; onSetup(): void }) {
  const [status, reload] = useStatus(1500);
  const picked = useState<BrowserId>(detectBrowser);
  useEffect(() => {
    if (focus && status) document.getElementById(focus)?.scrollIntoView({ block: "center" });
  }, [focus, !!status]);
  if (!status) return null;
  const { capture } = status;

  return (
    <div className="flex min-h-screen justify-center px-6 py-16">
      <main className="flex w-full max-w-[560px] flex-col gap-6">
        <header className="flex items-center gap-2">
          <Mark />
          <h1 className="flex-1 font-semibold text-xl">Bookmarkio</h1>
          <Button variant="ghost" className="-me-3" onClick={onSetup}>Run setup again</Button>
        </header>

        <Card><li className="p-4"><Connect status={status} onConnected={reload} /></li></Card>

        <Card>
          <Row title="Back up what you save as you browse">
            <Switch label="Back up what you save as you browse" checked={capture.on} onChange={(on) => void updateCapture((c) => ({ ...c, on }))} />
          </Row>
          {capture.on && (
            <>
              {status.userScripts === "unsupported" && (
                <li className="p-4 text-muted-foreground">This browser is too old to back up as you browse. Update it, and saving pages works meanwhile.</li>
              )}
              {status.userScripts === "off" && (
                <li id="scripts" className="flex animate-rise flex-col gap-6 bg-muted p-4">
                  <div className="flex flex-col gap-2">
                    <div className="font-medium">Allow user scripts to start backing up</div>
                    {picked[0] !== "firefox" && <Picker id={picked[0]} onPick={picked[1]} />}
                  </div>
                  <UserScriptsGuide state={status.userScripts} browser={picked[0]} resume="" />
                </li>
              )}
              {status.catalog.map((p) => <PlatformRow key={p.id} plugin={p} status={status} />)}
              <Activity status={status} />
            </>
          )}
        </Card>
      </main>
    </div>
  );
}

function Row({ title, children }: { title: string; children: ReactNode }) {
  return (
    <li className="flex items-center gap-4 px-4 py-3">
      <span className="flex-1 font-medium">{title}</span>
      {children}
    </li>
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
