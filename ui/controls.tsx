import { useEffect, useState, type ReactNode } from "react";
import type { MediaPolicy } from "../src/contracts.ts";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NumberField, NumberFieldDecrement, NumberFieldGroup, NumberFieldIncrement, NumberFieldInput } from "@/components/ui/number-field";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Switch } from "@/components/ui/switch";

/** The bar at the top of every view; the trigger opens the sidebar on narrow windows. */
export function PageHeader({ children }: { children: ReactNode }) {
  return (
    <header className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-3 border-b bg-background/90 px-4 backdrop-blur">
      <SidebarTrigger className="md:hidden" />
      {children}
    </header>
  );
}

/** A destructive button that asks first; window.confirm is not reliable inside the desktop webview. */
export function Confirm({ label, question, onConfirm }: { label: string; question: string; onConfirm(): void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger render={<Button variant="destructive-outline" size="sm" />}>{label}</AlertDialogTrigger>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{question}</AlertDialogTitle>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="ghost" />}>Cancel</AlertDialogClose>
          <AlertDialogClose render={<Button variant="destructive" />} onClick={onConfirm}>
            {label}
          </AlertDialogClose>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

const SWITCHES = [
  ["enabled", "Save attachments"],
  ["images", "Images"],
  ["videos", "Videos"],
  ["other", "Other files"],
] as const;

export function MediaControls({ policy, onChange }: { policy: MediaPolicy; onChange(policy: MediaPolicy): void }) {
  // Local so an emptied field can snap back to the saved value.
  const [maxMb, setMaxMb] = useState<number | null>(policy.maxMb);
  useEffect(() => setMaxMb(policy.maxMb), [policy.maxMb]);
  return (
    <fieldset className="flex flex-wrap items-center gap-x-6 gap-y-3">
      {SWITCHES.map(([key, label]) => (
        <Label key={key} className="font-normal">
          <Switch
            checked={policy[key]}
            disabled={key !== "enabled" && !policy.enabled}
            onCheckedChange={(checked) => onChange({ ...policy, [key]: checked })}
          />
          {label}
        </Label>
      ))}
      <div className="inline-flex items-center gap-2 text-sm">
        Max file size
        <NumberField
          className="w-32"
          min={1}
          value={maxMb}
          disabled={!policy.enabled}
          onValueChange={setMaxMb}
          onValueCommitted={(value) => (value && value !== policy.maxMb ? onChange({ ...policy, maxMb: value }) : setMaxMb(policy.maxMb))}
        >
          <NumberFieldGroup>
            <NumberFieldDecrement />
            <NumberFieldInput aria-label="Max file size in MB" onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
            <NumberFieldIncrement />
          </NumberFieldGroup>
        </NumberField>
        MB
      </div>
    </fieldset>
  );
}
