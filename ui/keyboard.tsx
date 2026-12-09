import { KeyboardIcon, RotateCcwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Pane, Section, SettingRow } from "./controls.tsx";
import { ACTIONS, recorded, refusal, resetAll, resetBinding, setBinding, useBinding, useBindings, type ActionId } from "./shortcuts.ts";
import { Button } from "@/components/fluid/button";
import { formatShortcut, useIsMac } from "@/components/fluid/command-menu";
import { KeyCaps } from "@/lib/key-cap";

const GROUPS = [...new Set(ACTIONS.map((a) => a.group))];

/** Every key the app answers to: click one to press its new keys, Esc to cancel, Backspace to clear. */
export function Keyboard() {
  const [recording, setRecording] = useState<ActionId>();
  const [refused, setRefused] = useState<{ id: ActionId; why: string }>();
  const changed = Object.keys(useBindings()).length > 0;

  // Captured before anything else sees the key: the dialog's Escape must only cancel the recording.
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return setRecording(undefined);
      const keys = e.key === "Backspace" || e.key === "Delete" ? "" : recorded(e);
      if (keys === undefined) return; // a modifier alone: wait for the rest
      const why = refusal(recording, keys);
      setRefused(why ? { id: recording, why } : undefined);
      if (why) return;
      setBinding(recording, keys);
      setRecording(undefined);
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [recording]);

  return (
    <Pane icon={<KeyboardIcon />} title="Keyboard" actions={<Button variant="ghost" size="compact" disabled={!changed} onClick={resetAll}>Reset all</Button>}>
      {GROUPS.map((group) => (
        <Section key={group} title={group}>
          {ACTIONS.filter((a) => a.group === group).map(({ id, label }) => (
            <Row key={id} id={id} label={label} recording={recording === id} why={refused?.id === id ? refused.why : undefined} onRecord={() => (setRefused(undefined), setRecording(recording === id ? undefined : id))} />
          ))}
        </Section>
      ))}
    </Pane>
  );
}

// Raised caps in a recessed tray (measured from the macOS keycap reference): a 1px top
// highlight and a 1.5-2px darker lip under each cap; the tray is inset, not outlined.
const TRAY = [
  "inline-flex items-center gap-0.5 rounded-[10px] p-[3px] pb-1 outline-none",
  "bg-[#dcdcda] ring-1 ring-[#cfcfcd] ring-inset dark:bg-[#191919] dark:shadow-[inset_0_2px_3px_#000] dark:ring-[#2a2a2a]",
  "focus-visible:ring-2 focus-visible:ring-ring",
  "[&_kbd]:h-[22px] [&_kbd]:min-w-[22px] [&_kbd]:rounded-[7px] [&_kbd]:px-1.5 [&_kbd]:text-xs [&_kbd]:ring-0",
  "[&_kbd]:bg-linear-to-b [&_kbd]:from-[#f6f5f1] [&_kbd]:to-[#f1f0ec] [&_kbd]:text-[#2a2a2a] [&_kbd]:shadow-[inset_0_1px_0_#fff,0_1.5px_0_#c9c7c3]",
  "dark:[&_kbd]:from-[#272727] dark:[&_kbd]:to-[#1e1e1e] dark:[&_kbd]:text-[#e5e5e5] dark:[&_kbd]:shadow-[inset_0_1px_0_rgb(255_255_255/0.16),0_2px_0_#090909]",
].join(" ");

function Row({ id, label, recording, why, onRecord }: { id: ActionId; label: string; recording: boolean; why?: string; onRecord(): void }) {
  const keys = useBinding(id);
  const mac = useIsMac();
  const edited = keys !== ACTIONS.find((a) => a.id === id)!.combo;
  return (
    <SettingRow label={label}>
      {why && <span role="alert" className="text-destructive-foreground text-xs">{why}</span>}
      {edited && <Button variant="ghost" size="icon-compact" aria-label={`Reset ${label}`} onClick={() => resetBinding(id)}><RotateCcwIcon /></Button>}
      {/* The keys are the control: raised caps in a recessed tray, no button around them. */}
      <button
        type="button"
        aria-label={`Change keys for ${label}`}
        onClick={onRecord}
        className={TRAY}
        aria-expanded={recording}
      >
        {recording ? <span className="inline-flex h-[22px] items-center px-2 text-muted-foreground text-xs motion-safe:animate-pulse">Press keys</span> : keys ? <KeyCaps keys={formatShortcut(keys, mac)} className="gap-1" /> : <span className="inline-flex h-[22px] items-center px-2 text-muted-foreground text-xs">None</span>}
      </button>
    </SettingRow>
  );
}
