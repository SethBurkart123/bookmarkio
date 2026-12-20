import { useState } from "react";
import { allowSites, turnOff, turnOn } from "../../lib/actions";
import { isOn, type CatalogPlugin, type Status } from "../../lib/capture";
import { Button, cn, listOf, PlatformMark, siteOf, Switch } from "../../components/ui";
import { CAPTURE_RUNTIME } from "../../../src/capture/types";

/** What leaves the browser, said before anything is switched on. Setup and settings both show it. */
export const CAPTURE_LEAD = "Bookmarkio gets only what you save on these sites, and which account saved it.";

/** A platform the backend can back up, with its switch. Turning it on asks the browser for its sites in the same click. */
export function PlatformRow({ plugin, status }: { plugin: CatalogPlugin; status: Status }) {
  const on = isOn(status.capture, plugin.id);
  const [denied, setDenied] = useState(false);
  // A plugin built for a newer extension can't be switched on, but one already on keeps its switch to turn it off.
  const outdated = plugin.runtime > CAPTURE_RUNTIME;
  // Allowing its sites would start nothing until the extension is updated, so an outdated plugin only asks for that.
  const blocked = on && !outdated && status.missingSites.includes(plugin.id);
  const asked = (answer: Promise<boolean>) => {
    setDenied(false);
    void answer.then((ok) => setDenied(!ok));
  };
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <PlatformMark plugin={plugin} />
      <div className="min-w-0 flex-1">
        <div className="font-medium">{plugin.name}</div>
        <div className={cn("truncate text-muted-foreground text-sm", (denied || blocked || (on && outdated)) && "text-warning-foreground")}>
          {denied ? `${siteOf(plugin)} wasn't allowed` : blocked ? `Allow ${siteOf(plugin)} to start` : on && outdated ? "Update the extension to start" : listOf(plugin.feeds.map((f) => f.name))}
        </div>
      </div>
      {blocked && <Button size="sm" variant="secondary" aria-label={`Allow ${siteOf(plugin)}`} onClick={() => asked(allowSites(plugin))}>Allow</Button>}
      {outdated && !on ? (
        <span className="text-muted-foreground text-sm">Update the extension</span>
      ) : (
        // Shows the stored setting, so one waiting on its sites can still be switched off; Allow asks for them.
        <Switch
          label={`Back up ${plugin.name}`}
          checked={on}
          onChange={(next) => {
            if (next) asked(turnOn(plugin));
            else {
              setDenied(false);
              void turnOff(plugin);
            }
          }}
        />
      )}
    </li>
  );
}
