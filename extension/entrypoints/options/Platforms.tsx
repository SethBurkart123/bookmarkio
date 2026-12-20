import { useState } from "react";
import { turnOff, turnOn } from "../../lib/actions";
import type { CatalogPlugin, Status } from "../../lib/capture";
import { cn, listOf, PlatformMark, siteOf, Switch } from "../../components/ui";

/** A platform the backend can back up, with its switch. Turning it on asks the browser for its sites in the same click. */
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
            if (next) void turnOn(plugin).then((ok) => setDenied(!ok));
            else void turnOff(plugin);
          }}
        />
      )}
    </li>
  );
}
