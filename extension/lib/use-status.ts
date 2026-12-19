import { useCallback, useEffect, useState } from "react";
import type { Status } from "./capture";
import { ask } from "./messages";

/** The background's status, kept fresh while the page is open: on storage changes and every few seconds. */
export function useStatus(everyMs = 2500) {
  const [status, setStatus] = useState<Status>();
  const reload = useCallback(() => ask({ type: "status" }).then(setStatus, () => {}), []);
  useEffect(() => {
    void ask({ type: "refresh" }).then(setStatus, () => void reload());
    const timer = setInterval(() => document.visibilityState === "visible" && void reload(), everyMs);
    const changed = () => void reload();
    browser.storage.onChanged.addListener(changed);
    return () => {
      clearInterval(timer);
      browser.storage.onChanged.removeListener(changed);
    };
  }, [everyMs, reload]);
  return [status, reload, setStatus] as const;
}
