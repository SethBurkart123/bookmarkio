import { useEffect, useState } from "react";
import type { Api } from "../src/contracts.ts";
import { api } from "./api.ts";
import { PILL } from "./tags.tsx";
import { Button } from "@/components/fluid/button";
import { Checkbox } from "@/components/fluid/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/fluid/dialog";
import { Spinner } from "@/components/ui/spinner";
import { toastManager } from "@/components/ui/toast";

type Suggestion = Api["GET /api/auto-tags"]["out"][number];
const keyOf = (s: Suggestion) => `${s.id}\n${s.tag}`;

/** Auto-tag: each untagged post with the existing tag that fits it, to uncheck what doesn't before applying the rest. */
export function AutoTagDialog({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg">{open && <Review onDone={() => onOpenChange(false)} />}</DialogContent>
    </Dialog>
  );
}

function Review({ onDone }: { onDone(): void }) {
  const [list, setList] = useState<Suggestion[]>();
  const [off, setOff] = useState(new Set<string>());
  const [busy, setBusy] = useState(false);
  useEffect(() => void api("GET /api/auto-tags").then(setList), []);
  const chosen = list?.filter((s) => !off.has(keyOf(s))) ?? [];
  const toggle = (key: string) =>
    setOff((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const apply = () => {
    setBusy(true);
    api("POST /api/auto-tags", { body: { suggestions: chosen.map(({ id, tag }) => ({ id, tag })) } })
      .then(({ applied }) => {
        toastManager.add({ type: "success", title: `Tagged ${applied} ${applied === 1 ? "post" : "posts"}` });
        dispatchEvent(new Event("bookmarkest:tags"));
        onDone();
      })
      .finally(() => setBusy(false));
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>Auto-tag untagged</DialogTitle>
        <DialogDescription>Untagged posts, each with the tag of yours that fits it best.</DialogDescription>
      </DialogHeader>
      {!list ? (
        <Spinner className="mx-auto my-8 size-5 text-muted-foreground" />
      ) : !list.length ? (
        <p className="py-8 text-center text-muted-foreground text-sm">Nothing to suggest.</p>
      ) : (
        <ul className="-mx-2 max-h-[60svh] overflow-y-auto">
          {list.map((s) => (
            <li key={keyOf(s)}>
              <label className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-sm hover:bg-hover">
                <Checkbox checked={!off.has(keyOf(s))} onCheckedChange={() => toggle(keyOf(s))} />
                <span className="min-w-0 flex-1 truncate" title={s.title}>{s.title || "Untitled"}</span>
                <span className={PILL}>{s.tag}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <DialogFooter>
        <Button size="compact" loading={busy} disabled={!chosen.length || busy} onClick={apply}>
          {chosen.length ? `Apply ${chosen.length}` : "Apply"}
        </Button>
      </DialogFooter>
    </>
  );
}
