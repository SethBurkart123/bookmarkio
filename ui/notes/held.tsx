import { useSyncExternalStore } from "react";
import { discard, held, keep } from "./save.ts";
import { Button } from "@/components/fluid/button";

const subscribe = (notify: () => void) => (addEventListener("bookmarkest:held", notify), () => removeEventListener("bookmarkest:held", notify));

/** Edits the server could not take because the document changed or vanished elsewhere. A changed one still shows in its editor, to edit before keeping. */
export function Held() {
  const drafts = useSyncExternalStore(subscribe, held);
  return (
    <div className="fixed right-4 bottom-4 z-50 flex w-80 flex-col gap-2">
      {drafts.map(({ key, state, body }) => (
        <div key={key} className="rounded-xl border bg-popover p-3 text-popover-foreground text-sm shadow-lg">
          <p className="font-medium">{state === "missing" ? "Deleted elsewhere" : "Changed elsewhere"}</p>
          <p className="mt-1 line-clamp-2 text-muted-foreground">{Object.values(body).join(" ")}</p>
          <div className="mt-2 flex gap-2">
            {state === "conflict" && <Button size="xs" onClick={() => keep(key)}>Keep mine</Button>}
            <Button size="xs" variant="tertiary" onClick={() => void navigator.clipboard.writeText(Object.values(body).join("\n\n"))}>Copy</Button>
            <Button size="xs" variant="ghost" onClick={() => discard(key)}>Discard</Button>
          </div>
        </div>
      ))}
    </div>
  );
}
