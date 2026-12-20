import { CheckIcon, LoaderCircleIcon } from "lucide-react";
import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { isLocal, LOCAL, parseUrl, reach } from "../../lib/api";
import type { Status } from "../../lib/capture";
import { ask } from "../../lib/messages";
import { Button, cn, FIELD, LINK } from "../../components/ui";

const where = (server: string) => (isLocal(server) ? "on this computer" : `at ${new URL(server).host}`);

/** What the connection is doing, as a heading. */
export const connectTitle = ({ connection, server }: Status) =>
  connection === "ok"
    ? `Connected to Bookmarkio ${where(server)}`
    : connection === "unpaired"
      ? "Enter the pairing code"
      : isLocal(server) ? "Waiting for Bookmarkio to open" : `Can't reach Bookmarkio ${where(server)}`;

export const PAIR_HINT = "In Bookmarkio, open Settings, then Devices, and choose Pair a browser.";

/**
 * Where this browser saves to, and the one thing to do when it can't: open the app, or enter the pairing code.
 * Untitled where the page's own heading already says which (setup).
 */
export function Connect({ status, onConnected, titled = true }: { status: Status; onConnected(): void; titled?: boolean }) {
  const [editing, setEditing] = useState(false);
  const local = isLocal(status.server);
  const title = titled ? connectTitle(status) : undefined;
  // Below a line with an icon, the link lines up with that line's text: past the 24px icon and the 12px gap.
  const indent = status.connection === "down" || (status.connection === "ok" && !!title);

  return (
    <div className="flex flex-col gap-4">
      {status.connection === "ok" ? (
        title && <Line icon={<CheckIcon className="text-success" strokeWidth={3} />} title={title} />
      ) : status.connection === "unpaired" ? (
        <Line title={title}>
          {titled && PAIR_HINT}
          <CodeEntry onPaired={onConnected} />
        </Line>
      ) : (
        <Line icon={<LoaderCircleIcon className="animate-spin text-muted-foreground" />} title={title}>
          {local ? "This connects as soon as the app is running." : "Check that it's running there."}
        </Line>
      )}
      <div className={cn(indent && "ps-9")}>
        {editing ? (
          <Address server={status.server} onDone={() => setEditing(false)} />
        ) : (
          <button onClick={() => setEditing(true)} className={cn(LINK, "text-sm")}>
            {local ? "Bookmarkio is on another computer?" : "Change address"}
          </button>
        )}
      </div>
    </div>
  );
}

function Line({ icon, title, children }: { icon?: ReactNode; title?: string; children?: ReactNode }) {
  return (
    <div className="flex gap-3">
      {icon && <span className="grid size-6 shrink-0 place-items-center [&_svg]:size-4">{icon}</span>}
      <div className={cn("min-w-0 flex-1 text-muted-foreground", title ? "text-sm" : "leading-6")}>
        {title && <div className="font-medium text-base text-foreground leading-6">{title}</div>}
        {children}
      </div>
    </div>
  );
}

function Address({ server, onDone }: { server: string; onDone(): void }) {
  const [value, setValue] = useState(server);
  const [error, setError] = useState<string>();
  const parsed = parseUrl(value);
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!parsed || !/^https?:$/.test(parsed.protocol)) return setError("Enter an address like http://192.168.1.20:4748");
        // Asking for a remote origin has to happen inside the click.
        void reach(parsed.origin).then(async (ok) => {
          if (!ok) return setError(`${parsed.host} wasn't allowed`);
          await browser.storage.local.set({ server: parsed.origin });
          onDone();
        });
      }}
    >
      <div className="flex gap-2">
        <input aria-label="Bookmarkio address" value={value} onChange={(e) => setValue(e.target.value)} placeholder={LOCAL} className={cn(FIELD, "h-10")} />
        <Button type="submit" size="lg" variant="secondary">Connect</Button>
      </div>
      <p className={cn("text-muted-foreground text-sm", error && "text-destructive-foreground")}>
        {error ?? (parsed && !isLocal(parsed.origin) && parsed.protocol === "http:" ? "Plain http isn't encrypted. Use it only at home or over a VPN." : "On the other computer, open Bookmarkio's Settings, then Devices, and set a listen address for Browsers on other computers.")}
      </p>
    </form>
  );
}

/** Six boxes that behave like one field: type, paste the whole code, or backspace across them. */
function CodeEntry({ onPaired }: { onPaired(): void }) {
  const [digits, setDigits] = useState<string[]>(Array(6).fill(""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const boxes = useRef<(HTMLInputElement | null)[]>([]);
  const code = digits.join("");

  useEffect(() => {
    if (code.length !== 6) return;
    setBusy(true);
    void ask({ type: "pair", code }).then((r) => {
      if (r.ok) {
        setBusy(false);
        return onPaired();
      }
      // The boxes have to be enabled again before the first one can take focus.
      flushSync(() => {
        setBusy(false);
        setError(r.error);
        setDigits(Array(6).fill(""));
      });
      boxes.current[0]?.focus();
    });
  }, [code]);

  const put = (at: number, text: string) => {
    const chars = text.replace(/\D/g, "").slice(0, 6 - at).split("");
    const next = [...digits];
    chars.forEach((c, i) => (next[at + i] = c));
    setDigits(next);
    setError(undefined);
    boxes.current[Math.min(at + chars.length, 5)]?.focus();
  };

  const onKey = (at: number) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace" && !digits[at] && at > 0) {
      e.preventDefault();
      setDigits(digits.map((d, i) => (i === at - 1 ? "" : d)));
      boxes.current[at - 1]?.focus();
    } else if (e.key === "ArrowLeft") boxes.current[at - 1]?.focus();
    else if (e.key === "ArrowRight") boxes.current[at + 1]?.focus();
  };

  return (
    <div className="mt-3 flex flex-col gap-2">
      <div className="flex items-center gap-2" onPaste={(e: ClipboardEvent) => (e.preventDefault(), put(0, e.clipboardData.getData("text")))}>
        {digits.map((d, i) => (
          <input
            key={i}
            ref={(el) => void (boxes.current[i] = el)}
            autoFocus={i === 0}
            inputMode="numeric"
            aria-label={`Digit ${i + 1}`}
            value={d}
            disabled={busy}
            onChange={(e) => (e.target.value ? put(i, e.target.value.slice(-1)) : setDigits(digits.map((x, j) => (j === i ? "" : x))))}
            onKeyDown={onKey(i)}
            className={cn(
              "h-11 w-10 rounded-lg border border-input bg-background text-center font-semibold text-foreground text-xl tabular-nums outline-none transition-[border-color,box-shadow] focus:border-ring focus:ring-3 focus:ring-ring/15",
              i === 3 && "ms-2",
              error && "border-destructive/60",
            )}
          />
        ))}
        {busy && <LoaderCircleIcon className="ms-1 size-4 animate-spin" />}
      </div>
      {error && <p className="text-destructive-foreground">{error}</p>}
    </div>
  );
}
