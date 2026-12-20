import { useEffect, useState } from "react";
import { Settings } from "./Settings";
import { Welcome } from "./Welcome";

const route = () => location.hash.slice(1);

/** One page for setup (#welcome, or #welcome-done after the reload that allowing user scripts takes) and settings (#scripts scrolls to the user scripts steps). */
export function App() {
  const [hash, setHash] = useState(route);
  useEffect(() => {
    const changed = () => setHash(route());
    addEventListener("hashchange", changed);
    return () => removeEventListener("hashchange", changed);
  }, []);
  const go = (next: string) => {
    history.replaceState(null, "", next ? `#${next}` : location.pathname);
    setHash(next);
    scrollTo(0, 0);
  };
  if (hash.startsWith("welcome")) return <Welcome done={hash === "welcome-done"} onExit={() => go("")} />;
  return <Settings focus={hash === "scripts" ? "scripts" : undefined} onSetup={() => go("welcome")} />;
}
