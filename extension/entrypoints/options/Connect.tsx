import { CheckIcon, GlobeIcon, LaptopIcon, LoaderCircleIcon, PlugZapIcon } from "lucide-react";
import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { isLocal, LOCAL, reach } from "../../lib/api";
import type { Status } from "../../lib/capture";
import { ask } from "../../lib/messages";
import { Button, cn, FIELD } from "../../components/ui";

/** Where this browser saves to, and the one thing to do when it can't: open the app, or enter the pairing code. */
export function Connect({ status, onConnected, compact, flat }: { status: Status; onConnected(): void; compact?: boolean; flat?: boolean }) {
  const [editing, setEditing] = useState(false);
  const local = isLocal(status.server);
  const where = local ? "on this computer" : new URL(status.server).host;

  return (
    <div className={cn("flex flex-col gap-3", flat && "[&>div:first-child]:border-0 [&>div:first-child]:p-0 [&>div:first-child]:shadow-none")}>
      {status.connection === "ok" ? (
        <Card tone="ok" icon={<CheckIcon strokeWidth={3} />} title={`Connected to Bookmarkio ${local ? "on this computer" : `at ${where}`}`}>
          {local ? "Saves go straight into your library." : "Saves and captures go to that computer."}
        </Card>
      ) : status.connection === "unpaired" ? (
        <Card tone="brand" icon={<PlugZapIcon />} title={`Pair this browser with Bookmarkio ${local ? "" : `at ${where}`}`.trim()}>
          In Bookmarkio, open <b className="font-medium text-foreground">Settings, Devices</b> and choose <b className="font-medium text-foreground">Pair a browser</b>. Enter the code it shows.
          <CodeEntry onPaired={onConnected} />
        </Card>
      ) : (
        <Card tone="warn" icon={<LoaderCircleIcon className="animate-spin" />} title={local ? "Waiting for Bookmarkio to open" : `Can't reach ${where}`}>
          {local ? "Open the Bookmarkio app on this computer. This page connects as soon as it's running." : "Check that Bookmarkio is running there and that this address is right."}
        </Card>
      )}

      {!compact && !editing && (
        <button onClick={() => setEditing(true)} className="self-start text-[13px] text-muted-foreground hover:text-foreground">
          {local ? "Bookmarkio runs on another computer?" : "Use a different address"}
        </button>
      )}
      {(editing || compact) && <Address server={status.server} onDone={() => setEditing(false)} />}
    </div>
  );
}

function Card({ tone, icon, title, children }: { tone: "ok" | "warn" | "brand"; icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <div className="flex animate-rise gap-3.5 rounded-2xl border bg-card p-4 shadow-[0_1px_2px_rgb(0_0_0/0.04)]">
      <span className={cn(
        "grid size-9 shrink-0 place-items-center rounded-xl [&_svg]:size-[18px]",
        tone === "ok" && "bg-success text-white",
        tone === "warn" && "bg-warning/15 text-warning-foreground",
        tone === "brand" && "bg-brand/10 text-brand",
      )}>{icon}</span>
      <div className="min-w-0 flex-1 text-[13.5px] text-muted-foreground leading-relaxed">
        <div className="font-medium text-[14.5px] text-foreground leading-6">{title}</div>
        {children}
      </div>
    </div>
  );
}

function Address({ server, onDone }: { server: string; onDone(): void }) {
  const [value, setValue] = useState(server);
  const [error, setError] = useState<string>();
  const parsed = URL.parse(value.trim()) ?? URL.parse(`http://${value.trim()}`);
  const remote = parsed && !isLocal(parsed.origin);
  return (
    <form
      className="flex animate-rise flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!parsed || !/^https?:$/.test(parsed.protocol)) return setError("Enter an address like http://192.168.1.20:4748");
        const next = parsed.origin;
        // Asking for a remote origin has to happen inside the click.
        void reach(next).then(async (ok) => {
          if (!ok) return setError(`${parsed.host} wasn't allowed, so the extension can't reach it`);
          await browser.storage.local.set({ server: next });
          setError(undefined);
          onDone();
        });
      }}
    >
      <div className="flex gap-2">
        <label className={cn(FIELD, "flex h-10 items-center gap-2")}>
          {remote ? <GlobeIcon className="size-4 shrink-0 text-muted-foreground" /> : <LaptopIcon className="size-4 shrink-0 text-muted-foreground" />}
          <input aria-label="Bookmarkio address" value={value} onChange={(e) => setValue(e.target.value)} placeholder={LOCAL} className="h-full min-w-0 flex-1 bg-transparent text-[14px] outline-none" />
        </label>
        <Button type="submit" size="lg" variant="secondary" className="h-10">Connect</Button>
        {!isLocal(server) && <Button type="button" size="lg" variant="ghost" className="h-10" onClick={() => void browser.storage.local.set({ server: LOCAL }).then(onDone)}>This computer</Button>}
      </div>
      <p className={cn("text-[12.5px] text-muted-foreground", error && "text-destructive-foreground")}>
        {error ?? (remote && parsed.protocol === "http:" ? "Plain http isn't encrypted. Fine at home or over Tailscale, not on public Wi-Fi." : "On another computer, turn on Browser capture listening in Bookmarkio's Devices settings first.")}
      </p>
    </form>
  );
}

/** Six boxes that behave like one field: type, paste the whole code, or backspace across them. */
function CodeEntry({ onPaired }: { onPaired(): void }) {
  const [digits, setDigits] = useState<string[]>(Array(6).fill(""));
  const [state, setState] = useState<"idle" | "busy" | { error: string }>("idle");
  const boxes = useRef<(HTMLInputElement | null)[]>([]);
  const code = digits.join("");

  useEffect(() => {
    if (code.length !== 6) return;
    setState("busy");
    void ask({ type: "pair", code }).then((r) => {
      if (r.ok) onPaired();
      else {
        setState({ error: r.error });
        setDigits(Array(6).fill(""));
        boxes.current[0]?.focus();
      }
    });
  }, [code]);

  const put = (at: number, text: string) => {
    const chars = text.replace(/\D/g, "").slice(0, 6 - at).split("");
    if (!chars.length) return;
    const next = [...digits];
    chars.forEach((c, i) => (next[at + i] = c));
    setDigits(next);
    boxes.current[Math.min(at + chars.length, 5)]?.focus();
    if (state !== "busy") setState("idle");
  };

  const onKey = (at: number) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace" && !digits[at] && at > 0) {
      const next = [...digits];
      next[at - 1] = "";
      setDigits(next);
      boxes.current[at - 1]?.focus();
      e.preventDefault();
    } else if (e.key === "ArrowLeft") boxes.current[at - 1]?.focus();
    else if (e.key === "ArrowRight") boxes.current[at + 1]?.focus();
  };

  return (
    <div className="mt-3.5 flex flex-col gap-2">
      <div className="flex items-center gap-2" onPaste={(e: ClipboardEvent) => { e.preventDefault(); put(0, e.clipboardData.getData("text")); }}>
        {digits.map((d, i) => (
          <input
            key={i}
            ref={(el) => void (boxes.current[i] = el)}
            autoFocus={i === 0}
            inputMode="numeric"
            aria-label={`Digit ${i + 1}`}
            value={d}
            disabled={state === "busy"}
            onChange={(e) => {
              const v = e.target.value.replace(/\D/g, "");
              if (!v) {
                const next = [...digits];
                next[i] = "";
                setDigits(next);
              } else put(i, v.slice(-1));
            }}
            onKeyDown={onKey(i)}
            className={cn(
              "h-12 w-10 rounded-xl border border-input bg-background text-center font-semibold text-[20px] text-foreground tabular-nums outline-none transition-[border-color,box-shadow] focus:border-ring focus:ring-[3px] focus:ring-ring/15",
              i === 3 && "ms-2",
              typeof state === "object" && "border-destructive/60",
            )}
          />
        ))}
        {state === "busy" && <LoaderCircleIcon className="ms-1 size-4 animate-spin text-muted-foreground" />}
      </div>
      {typeof state === "object" && <p className="text-[12.5px] text-destructive-foreground">{state.error}</p>}
    </div>
  );
}
