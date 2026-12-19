import { XIcon } from "lucide-react";
import { useState } from "react";
import { addInstance, removeInstance, turnOff, turnOn } from "../../lib/actions";
import { parseUrl } from "../../lib/api";
import type { CatalogPlugin, Status } from "../../lib/capture";
import { Button, Card, cn, FIELD, listOf, PlatformMark, siteOf, Switch } from "../../components/ui";

/** Every platform the backend can capture, each with its switch. Turning one on asks the browser for its sites in the same click. */
export function Platforms({ status }: { status: Status }) {
  if (!status.catalog.length) return <p className="text-muted-foreground">None of your plugins can capture from the browser yet.</p>;
  return <Card>{status.catalog.map((p) => <PlatformRow key={p.id} plugin={p} status={status} />)}</Card>;
}

export function PlatformRow({ plugin, status }: { plugin: CatalogPlugin; status: Status }) {
  const on = !!status.capture.plugins[plugin.id]?.on;
  const [denied, setDenied] = useState(false);
  const blocked = on && status.missingSites.includes(plugin.id);
  return (
    <>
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
    {plugin.instances && on && <Instances plugin={plugin} status={status} />}
    </>
  );
}

/** Self-hosted servers of a platform like Mastodon: each one is a site of its own to allow. */
function Instances({ plugin, status }: { plugin: CatalogPlugin; status: Status }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string>();
  return (
    // ps-15: past the 16px row padding, the 32px mark and the 12px gap, so servers line up with the platform's name.
    <li className="flex animate-rise flex-col gap-2 bg-muted px-4 py-3 ps-15">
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

