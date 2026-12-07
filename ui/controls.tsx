import { Trash2Icon } from "lucide-react";
import { useEffect, useState, type ComponentProps, type ReactElement, type ReactNode } from "react";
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
import { Button } from "@/components/fluid/button";
import { Card } from "@/components/fluid/card";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "@/components/ui/number-field";
import { ScrollArea } from "@/components/fluid/scroll-area";
import { Switch } from "@/components/fluid/switch";
import { Tooltip } from "@/components/fluid/tooltip";
import { surfaceClasses } from "@/lib/surface-classes";
import { useSurface } from "@/lib/surface-context";
import { cn } from "@/lib/utils";

/** A settings pane: a header (icon tile, title, an optional line under it, actions) that stays put over the scrolling content. */
export function Pane({ icon, title, meta, actions, children }: { icon: ReactNode; title: string; meta?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <>
      <header className="flex shrink-0 flex-wrap items-center gap-3 px-6 pt-6 pb-4 max-sm:px-4 max-sm:pt-1 sm:pe-16">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl border bg-card shadow-xs/5 *:size-5! [&>svg]:text-muted-foreground">{icon}</span>
        <div className="grid min-w-40 flex-1 justify-items-start gap-0.5">
          <h2 className="truncate font-semibold text-lg leading-6">{title}</h2>
          {meta}
        </div>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </header>
      <ScrollArea className="min-h-0 flex-1" viewportClassName="overscroll-contain">
        <div className="grid gap-8 px-6 pt-4 pb-8 max-sm:px-4">{children}</div>
      </ScrollArea>
    </>
  );
}

/** A titled card of rows; the rows' dividers run its full width. */
export function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="grid gap-2">
      <div className="flex h-7 items-center justify-between ps-1">
        <h3 className="font-medium text-muted-foreground text-sm">{title}</h3>
        {action}
      </div>
      <Card className="min-h-0 divide-y overflow-hidden rounded-xl border pb-0">{children}</Card>
    </section>
  );
}

/** A settings row: an optional icon and the label on the left, the control on the right. As a label, the whole row drives its control. */
export function SettingRow({ label, icon, as: Row = "div", className, children }: { label: ReactNode; icon?: ReactNode; as?: "div" | "label"; className?: string; children?: ReactNode }) {
  return (
    <Row
      className={cn(
        "flex min-h-12 items-center gap-3 px-4 py-2 has-data-disabled:text-muted-foreground [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground",
        Row === "label" && "hover:bg-hover has-data-disabled:hover:bg-transparent",
        className,
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate text-sm">{label}</span>
      {children && <div className="flex items-center gap-2">{children}</div>}
    </Row>
  );
}

/** A settings row that is a switch: label left, track right, a click anywhere on it toggles. */
export function SwitchRow({ icon, className, ...props }: { icon?: ReactNode } & ComponentProps<typeof Switch>) {
  return (
    <div className="relative [&>svg]:pointer-events-none [&>svg]:absolute [&>svg]:start-4 [&>svg]:top-1/2 [&>svg]:z-20 [&>svg]:size-4 [&>svg]:-translate-y-1/2 [&>svg]:text-muted-foreground">
      {icon}
      <Switch className={cn("min-h-12 flex-row-reverse justify-between px-4 hover:bg-hover", icon && "ps-11", className)} {...props} />
    </div>
  );
}

/** A quiet round icon button; its label is the tooltip. */
export function IconButton({ label, children, ...props }: { label: string; children: ReactNode } & ComponentProps<typeof Button>) {
  return (
    <Tooltip content={label}>
      <Button variant="tertiary" size="icon" aria-label={label} {...props}>
        {children}
      </Button>
    </Tooltip>
  );
}

/**
 * A quiet delete button that asks first; window.confirm is not reliable inside the desktop webview.
 * If onConfirm returns a promise, the dialog stays open with a spinner until it settles.
 */
export function Confirm({ label, question, description, onConfirm }: { label: string; question: string; description?: string; onConfirm(): void | Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const confirm = () => {
    setBusy(true);
    return Promise.resolve(onConfirm()).finally(() => {
      setBusy(false);
      setOpen(false);
    });
  };
  const trigger: ReactElement = <Button variant="ghost" size="icon-compact" className="hover:text-destructive-foreground" aria-label={label} />;
  return (
    <AlertDialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
      <Tooltip content={label}>
        <AlertDialogTrigger render={trigger}>
          <Trash2Icon />
        </AlertDialogTrigger>
      </Tooltip>
      <ConfirmPopup question={question} description={description} busy={busy}>
        <Button variant="destructive" loading={busy} onClick={confirm}>
          {label}
        </Button>
      </ConfirmPopup>
    </AlertDialog>
  );
}

/** An AlertDialog's popup drawn as a small Fluid dialog, centred: the question, a line under it, then Cancel and the given action. */
export function ConfirmPopup({ question, description, busy, children }: { question: string; description?: string; busy?: boolean; children: ReactNode }) {
  const level = Math.min(useSurface() + 4, 8); // as Fluid's DialogContent: four steps above what it opens over
  return (
    <AlertDialogPopup bottomStickOnMobile={false} className={cn("row-start-1 row-end-4 max-w-[400px] self-center rounded-xl border-0 p-6 before:hidden", surfaceClasses(level))}>
      <AlertDialogHeader className="gap-1.5 p-0 text-left max-sm:pb-0">
        <AlertDialogTitle className="font-semibold font-sans text-base leading-6">{question}</AlertDialogTitle>
        {description && <AlertDialogDescription>{description}</AlertDialogDescription>}
      </AlertDialogHeader>
      <AlertDialogFooter variant="bare" className="mt-6 flex-row justify-end p-0">
        <AlertDialogClose render={<Button variant="ghost" disabled={busy} />}>Cancel</AlertDialogClose>
        {children}
      </AlertDialogFooter>
    </AlertDialogPopup>
  );
}

const DEPENDENT_SWITCHES = [
  ["images", "Images"],
  ["videos", "Videos"],
  ["other", "Other files"],
] as const;

/** Rows for a card: the media switch, then the rules it governs, indented under it. */
export function MediaControls({ policy, onChange }: { policy: MediaPolicy; onChange(policy: MediaPolicy): void }) {
  // Local so the field can be typed in; on commit it shows the saved value until a save lands, as the switches do.
  const [maxMb, setMaxMb] = useState<number | null>(policy.maxMb);
  useEffect(() => setMaxMb(policy.maxMb), [policy.maxMb]);
  return (
    <>
      <SwitchRow label="Save media" checked={policy.enabled} onToggle={() => onChange({ ...policy, enabled: !policy.enabled })} />
      {DEPENDENT_SWITCHES.map(([key, label]) => (
        <SwitchRow key={key} label={label} className="ps-10" checked={policy[key]} disabled={!policy.enabled} onToggle={() => onChange({ ...policy, [key]: !policy[key] })} />
      ))}
      <SettingRow as="label" label="Skip files larger than" className="ps-10">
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
            <NumberFieldInput className="text-end tabular-nums" onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
          </NumberFieldGroup>
          <span className="text-muted-foreground text-sm">MB</span>
        </NumberField>
      </SettingRow>
    </>
  );
}
