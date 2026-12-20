import { useCallback, useEffect, useRef, useState } from "react";
import type { Status } from "./capture";
import { ask } from "./messages";

/**
 * The background's status, kept fresh while the page is open: on storage changes and every few seconds. While
 * Bookmarkio can't be reached, each poll reconnects, so opening the app clears the problem without a reload; an unpaired
 * browser waits for its code instead. Once connected, it still checks the connection every half minute.
 */
export function useStatus(everyMs = 2500) {
  const [status, setStatus] = useState<Status>();
  const checkedAt = useRef(0); // when the connection was last checked and found up; 0 while it's down
  const reload = useCallback(() => {
    const check = Date.now() - checkedAt.current > 30_000;
    return ask({ type: check ? "refresh" : "status" }).then((s) => {
      if (check) checkedAt.current = s.connection === "down" ? 0 : Date.now();
      setStatus(s);
    }, () => {});
  }, []);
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
