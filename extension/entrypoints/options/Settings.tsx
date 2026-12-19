import { ActivityIcon, KeyboardIcon, PlusIcon, RadioIcon, RotateCcwIcon, ServerIcon, XIcon } from "lucide-react";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { addInstance, removeInstance } from "../../lib/actions";
import { updateCapture, type CatalogPlugin, type Status } from "../../lib/capture";
import { ask } from "../../lib/messages";
import { useStatus } from "../../lib/use-status";
import { Button, cn, Dot, FIELD, Kbd, Mark, plural, Switch } from "../../components/ui";
import { Connect } from "./Connect";
import { UserScriptsGuide } from "./Guide";
import { PlatformRow } from "./Welcome";

const ago = (iso?: string) => {
  if (!iso) return;
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
};

export function Settings({ focus, onSetup }: { focus?: "scripts"; onSetup(): void }) {
  const [status, reload] = useStatus(1500);
  useEffect(() => {
    if (focus && status) document.getElementById(focus)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [focus, !!status]);
  if (!status) return null;
  const { capture } = status;

  return (
    <div className="flex min-h-screen justify-center px-6 py-10 sm:py-14">
      <main className="flex w-full max-w-[640px] animate-rise flex-col gap-8">
        <header className="flex items-center gap-2.5">
          <Mark className="size-6" />
          <h1 className="font-semibold text-[20px] tracking-[-0.02em]">Bookmarkio</h1>
          <span className="flex-1" />
          <Button variant="ghost" size="sm" onClick={onSetup}><RotateCcwIcon className="size-3.5!" /> Run setup again</Button>
        </header>

        <Section icon={<ServerIcon />} title="Connection">
          <div className="p-4"><Connect status={status} onConnected={reload} flat /></div>
        </Section>

        <Section
          icon={<RadioIcon />}
          title="Capture as you browse"
          description="Back up what you bookmark, like and repost on supported sites, with no extra clicks. Only saves leave your browser."
          action={<Switch label="Capture as you browse" checked={capture.on} onChange={(on) => void updateCapture((c) => ({ ...c, on }))} />}
        >
          {capture.on ? (
            <>
              <div id="scripts" className={cn("border-b p-4", status.userScripts !== "on" && "bg-warning/5")}>
                {status.userScripts === "on" ? (
                  <Row title="User scripts" detail="Allowed in this browser">
                    <span className="flex items-center gap-2 text-[13px] text-muted-foreground"><Dot tone="ok" /> On</span>
                  </Row>
                ) : (
                  <div className="flex flex-col gap-4">
                    <div>
                      <div className="font-medium text-[14px]">Allow user scripts to start capturing</div>
                      <p className="text-[13px] text-muted-foreground">Your browser keeps them off until you say so, once.</p>
                    </div>
                    <UserScriptsGuide state={status.userScripts} />
                  </div>
                )}
              </div>
              <ul className="divide-y">
                {status.catalog.map((p) => (
                  <Fragment key={p.id}>
                    <PlatformRow plugin={p} status={status} />
                    {p.instances && <Instances plugin={p} status={status} />}
                  </Fragment>
                ))}
                {!status.catalog.length && (
                  <li className="px-4 py-6 text-center text-[13px] text-muted-foreground">
                    {status.connection === "ok" ? "None of your plugins can capture from the browser yet." : "Connect to Bookmarkio to see which sites can be captured."}
                  </li>
                )}
              </ul>
              <div className="border-t p-4">
                <Row title="Pause capture" detail="Stops sending without turning sites off">
                  <Switch label="Pause capture" checked={capture.paused} onChange={(paused) => void updateCapture((c) => ({ ...c, paused }))} />
                </Row>
              </div>
            </>
          ) : (
            <div className="p-4 text-[13.5px] text-muted-foreground">Off. Bookmarkio saves only what you send it from the toolbar or the right-click menu.</div>
          )}
        </Section>

        {capture.on && <Activity status={status} />}

        <Section icon={<KeyboardIcon />} title="Saving">
          <div className="divide-y">
            <div className="p-4">
              <Row title="Open the saver" detail="On any page">
                <span className="flex gap-1"><Kbd>Alt</Kbd><Kbd>Shift</Kbd><Kbd>B</Kbd></span>
              </Row>
            </div>
            <div className="p-4">
              <Row title="Right-click" detail="Save a link, the page, or selected text as a highlight">
                <span className="text-[13px] text-muted-foreground">Save to Bookmarkio</span>
              </Row>
            </div>
          </div>
        </Section>
      </main>
    </div>
  );
}

function Section({ icon, title, description, action, children }: { icon: ReactNode; title: string; description?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-start gap-3 px-1">
        <span className="mt-0.5 text-muted-foreground [&_svg]:size-[18px]">{icon}</span>
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold text-[15px] tracking-[-0.01em]">{title}</h2>
          {description && <p className="mt-0.5 text-[13px] text-muted-foreground leading-relaxed">{description}</p>}
        </div>
        {action && <div className="pt-0.5">{action}</div>}
      </div>
      <div className="overflow-hidden rounded-2xl border bg-card shadow-[0_1px_2px_rgb(0_0_0/0.04)]">{children}</div>
    </section>
  );
}

function Row({ title, detail, children }: { title: string; detail?: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4">
      <div className="min-w-0 flex-1">
        <div className="font-medium text-[14px]">{title}</div>
        {detail && <div className="text-[13px] text-muted-foreground">{detail}</div>}
      </div>
      {children}
    </div>
  );
}

/** Self-hosted servers of a platform like Mastodon: each one is a site of its own to allow. */
function Instances({ plugin, status }: { plugin: CatalogPlugin; status: Status }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string>();
  const added = status.capture.plugins[plugin.id]?.instances ?? [];
  return (
    <li className="flex flex-col gap-2 bg-muted/40 px-4 py-3 ps-[68px]">
      {added.map((origin) => (
        <div key={origin} className="flex items-center gap-2 text-[13px]">
          <span className="flex-1 truncate">{new URL(origin).host}</span>
          <button aria-label={`Remove ${origin}`} onClick={() => void removeInstance(plugin, origin)} className="grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"><XIcon className="size-3.5" /></button>
        </div>
      ))}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const url = URL.parse(value.trim()) ?? URL.parse(`https://${value.trim()}`);
          if (!url || !url.hostname.includes(".")) return setError("Enter a server address, like social.example");
          void addInstance(plugin, url.origin).then((ok) => {
            setError(ok ? undefined : `${url.host} wasn't allowed`);
            if (ok) setValue("");
          });
        }}
      >
        <input value={value} onChange={(e) => setValue(e.target.value)} placeholder={`Add a ${plugin.name} server`} className={cn(FIELD, "h-8 bg-background text-[13px]")} />
        <Button size="sm" variant="secondary" className="h-8"><PlusIcon className="size-3.5!" /> Add</Button>
      </form>
      {error && <p className="text-[12px] text-destructive-foreground">{error}</p>}
    </li>
  );
}

function Activity({ status }: { status: Status }) {
  const [busy, setBusy] = useState(false);
  return (
    <Section icon={<ActivityIcon />} title="Activity">
      <div className="grid grid-cols-3 divide-x">
        <Stat value={status.sent.toLocaleString()} label="Saves sent" />
        <Stat value={status.queued.toLocaleString()} label="Waiting" />
        <Stat value={ago(status.lastSentAt) ?? "Never"} label="Last sent" />
      </div>
      {(status.queued > 0 || status.lastError) && (
        <div className="flex items-center gap-3 border-t px-4 py-3 text-[13px]">
          <span className={cn("min-w-0 flex-1 text-muted-foreground", status.lastError && "text-warning-foreground")}>
            {status.lastError ?? `${plural(status.queued, "save")} will send when Bookmarkio is reachable.`}
          </span>
          {status.queued > 0 && <Button size="sm" variant="secondary" busy={busy} onClick={() => (setBusy(true), void ask({ type: "flush" }).finally(() => setBusy(false)))}>Send now</Button>}
        </div>
      )}
    </Section>
  );
}

const Stat = ({ value, label }: { value: string; label: string }) => (
  <div className="px-4 py-3.5">
    <div className="font-semibold text-[18px] tabular-nums tracking-[-0.01em]">{value}</div>
    <div className="text-[12.5px] text-muted-foreground">{label}</div>
  </div>
);
