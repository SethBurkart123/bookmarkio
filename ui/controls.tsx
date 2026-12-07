import { useEffect, useState, type ReactNode } from "react";
import type { MediaPolicy } from "../src/contracts.ts";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "@/components/ui/number-field";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Switch } from "@/components/ui/switch";

/** The bar at the top of every view; the trigger opens the sidebar on narrow windows. */
export function PageHeader({ children }: { children: ReactNode }) {
  return (
    <header className="sticky top-0 z-10 flex h-12 shrink-0 items-center gap-3 border-b bg-background px-4">
      <SidebarTrigger className="md:hidden" />
      {children}
    </header>
  );
}

/**
 * A quiet destructive button that asks first; window.confirm is not reliable inside the desktop webview.
 * If onConfirm returns a promise, the dialog stays open with a spinner until it settles.
 */
export function Confirm({
  label,
  question,
  description,
  onConfirm,
}: {
  label: string;
  question: string;
  description?: string;
  onConfirm(): void | Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const confirm = () => {
    setBusy(true);
    return Promise.resolve(onConfirm()).finally(() => {
      setBusy(false);
      setOpen(false);
    });
  };
  return (
    <AlertDialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
      <AlertDialogTrigger
        render={<Button variant="ghost" size="sm" className="text-muted-foreground hover:bg-destructive/4 hover:text-destructive-foreground" />}
      >
        {label}
      </AlertDialogTrigger>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{question}</AlertDialogTitle>
          {description && <AlertDialogDescription>{description}</AlertDialogDescription>}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="ghost" disabled={busy} />}>Cancel</AlertDialogClose>
          <Button variant="destructive" loading={busy} onClick={confirm}>
            {label}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

/** A settings row: the label on the left, the control on the right. As a label, the whole row drives its control. */
export function SettingRow({ label, as: Row = "div", children }: { label: string; as?: "div" | "label"; children: ReactNode }) {
  return (
    <Row className="flex min-h-12 items-center gap-4 py-2 has-data-disabled:text-muted-foreground">
      <span className="min-w-0 flex-1 truncate font-medium text-sm">{label}</span>
      {children}
    </Row>
  );
}

const DEPENDENT_SWITCHES = [
  ["images", "Images"],
  ["videos", "Videos"],
  ["other", "Other files"],
] as const;

export function MediaControls({ policy, onChange }: { policy: MediaPolicy; onChange(policy: MediaPolicy): void }) {
  // Local so the field can be typed in; on commit it shows the saved value until a save lands, as the switches do.
  const [maxMb, setMaxMb] = useState<number | null>(policy.maxMb);
  useEffect(() => setMaxMb(policy.maxMb), [policy.maxMb]);
  return (
    <div className="divide-y">
      <SettingRow as="label" label="Save media">
        <Switch checked={policy.enabled} onCheckedChange={(enabled) => onChange({ ...policy, enabled })} />
      </SettingRow>
      <div className="ml-6 divide-y">
        {DEPENDENT_SWITCHES.map(([key, label]) => (
          <SettingRow key={key} as="label" label={label}>
            <Switch
              checked={policy[key]}
              disabled={!policy.enabled}
              onCheckedChange={(checked) => onChange({ ...policy, [key]: checked })}
            />
          </SettingRow>
        ))}
        <SettingRow as="label" label="Skip files larger than">
          <NumberField
            className="w-auto flex-row items-center"
            size="sm"
            min={1}
            value={maxMb}
            disabled={!policy.enabled}
            onValueChange={setMaxMb}
            onValueCommitted={(value) => {
              setMaxMb(policy.maxMb);
              if (value && value !== policy.maxMb) onChange({ ...policy, maxMb: value });
            }}
          >
            <NumberFieldGroup className="w-16">
              <NumberFieldInput onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
            </NumberFieldGroup>
            <span className="text-muted-foreground text-sm">MB</span>
          </NumberField>
        </SettingRow>
      </div>
    </div>
  );
}
