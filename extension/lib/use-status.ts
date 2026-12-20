import { useCallback, useEffect, useRef, useState } from "react";
import type { Status } from "./capture";
import { ask } from "./messages";

/**
 * The background's status, kept fresh while the page is open: on storage changes and every few seconds. While
 * Bookmarkio can't be reached, each poll reconnects, so opening the app clears the problem without a reload; an unpaired
 * browser waits for its code instead.
 */
export function useStatus(everyMs = 2500) {
  const [status, setStatus] = useState<Status>();
  const ok = useRef(false);
  const reload = useCallback(
    () => ask({ type: ok.current ? "status" : "refresh" }).then((s) => ((ok.current = s.connection !== "down"), setStatus(s)), () => {}),
    [],
  );
  useEffect(() => {
    void reload();
    const timer = setInterval(() => document.visibilityState === "visible" && void reload(), everyMs);
    const changed = () => void reload();
    browser.storage.onChanged.addListener(changed);
    return () => {
      clearInterval(timer);
      browser.storage.onChanged.removeListener(changed);
    };
  }, [everyMs, reload]);
  return [status, reload] as const;
}
