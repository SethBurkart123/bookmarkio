import { RotateCcwIcon, XIcon } from "lucide-react";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { addInstance, removeInstance } from "../../lib/actions";
import { parseUrl } from "../../lib/api";
import { updateCapture, type CatalogPlugin, type Status } from "../../lib/capture";
import { ask } from "../../lib/messages";
import { useStatus } from "../../lib/use-status";
import { Button, cn, FIELD, Mark, Switch } from "../../components/ui";
import { Connect } from "./Connect";
import { UserScriptsGuide } from "./Guide";
import { PlatformRow } from "./Welcome";

const ago = (iso: string) => {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.round(minutes / 60)} h ago`;
  return new Date(iso).toLocaleDateString();
};

export function Settings({ focus, onSetup }: { focus?: "scripts"; onSetup(): void }) {
  const [status, reload] = useStatus(1500);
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
          <Button variant="ghost" onClick={onSetup}><RotateCcwIcon /> Run setup again</Button>
        </header>

        <Card><div className="p-4"><Connect status={status} onConnected={reload} /></div></Card>

        <Card>
          <Row title="Back up what you save as you browse">
            <Switch label="Back up what you save as you browse" checked={capture.on} onChange={(on) => void updateCapture((c) => ({ ...c, on }))} />
          </Row>
          {capture.on && (
            <>
              {status.userScripts !== "on" && (
                <div id="scripts" className="flex flex-col gap-4 bg-warning/5 p-4">
                  <div className="font-medium">Allow user scripts to start</div>
                  <UserScriptsGuide state={status.userScripts} />
                </div>
              )}
              {status.catalog.map((p) => (
                <Fragment key={p.id}>
                  <PlatformRow plugin={p} status={status} />
                  {p.instances && <Instances plugin={p} status={status} />}
                </Fragment>
              ))}
              <Row title="Pause">
                <Switch label="Pause" checked={capture.paused} onChange={(paused) => void updateCapture((c) => ({ ...c, paused }))} />
              </Row>
              <Activity status={status} />
            </>
          )}
        </Card>
      </main>
    </div>
  );
}

const Card = ({ children }: { children: ReactNode }) => <ul className="divide-y overflow-hidden rounded-xl border bg-card">{children}</ul>;

function Row({ title, children }: { title: string; children: ReactNode }) {
  return (
    <li className="flex items-center gap-4 px-4 py-3">
      <span className="flex-1 font-medium">{title}</span>
      {children}
    </li>
  );
}

/** Self-hosted servers of a platform like Mastodon: each one is a site of its own to allow. */
function Instances({ plugin, status }: { plugin: CatalogPlugin; status: Status }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string>();
  return (
    // ps-15: past the 16px row padding, the 32px mark and the 12px gap, so servers line up with the platform's name.
    <li className="flex flex-col gap-2 bg-muted px-4 py-3 ps-15">
      {(status.capture.plugins[plugin.id]?.instances ?? []).map((origin) => (
        <div key={origin} className="flex items-center gap-2">
          <span className="flex-1 truncate">{new URL(origin).host}</span>
          <button aria-label={`Remove ${origin}`} onClick={() => void removeInstance(plugin, origin)} className="grid size-7 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"><XIcon className="size-4" /></button>
        </div>
      ))}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const url = parseUrl(value);
          if (!url?.hostname.includes(".")) return setError("Enter a server address, like social.example");
          void addInstance(plugin, url.origin).then((ok) => {
            setError(ok ? undefined : `${url.host} wasn't allowed`);
            if (ok) setValue("");
          });
        }}
      >
        <input value={value} onChange={(e) => setValue(e.target.value)} placeholder={`${plugin.name} server`} className={cn(FIELD, "h-8 rounded-lg")} />
        <Button variant="secondary">Add</Button>
      </form>
      {error && <p className="text-destructive-foreground">{error}</p>}
    </li>
  );
}

function Activity({ status }: { status: Status }) {
  const [busy, setBusy] = useState(false);
  const sent = `${status.sent.toLocaleString()} ${status.sent === 1 ? "save" : "saves"} sent${status.lastSentAt ? `, last ${ago(status.lastSentAt)}` : ""}`;
  return (
    <li className="flex items-center gap-4 px-4 py-3 text-muted-foreground text-sm">
      <span className="flex-1">
        {sent}
        {status.queued > 0 && `. ${status.queued.toLocaleString()} waiting${status.connection !== "ok" ? " until Bookmarkio is reachable" : ""}.`}
        {status.lastError && <span className="block text-warning-foreground">{status.lastError}</span>}
      </span>
      {status.queued > 0 && <Button size="sm" variant="secondary" busy={busy} onClick={() => (setBusy(true), void ask({ type: "flush" }).finally(() => setBusy(false)))}>Send now</Button>}
    </li>
  );
}
