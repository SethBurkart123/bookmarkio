import { Trash2Icon } from "lucide-react";
import { useEffect, useState, type ComponentProps, type ReactElement, type ReactNode } from "react";
import type { MediaPolicy, SettingField, Settings } from "../src/contracts.ts";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/fluid/select";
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
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "@/components/ui/number-field";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";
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
      <ScrollArea scrollFade overscrollContain className="flex-1">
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
      <Card className="divide-y">{children}</Card>
    </section>
  );
}

/** A settings row: an optional icon and the label on the left, the control on the right. As a label, the whole row drives its control. */
export function SettingRow({ label, icon, as: Row = "div", className, children }: { label: ReactNode; icon?: ReactNode; as?: "div" | "label"; className?: string; children?: ReactNode }) {
  return (
    <Row
      className={cn(
        "flex min-h-12 items-center gap-3 px-4 py-2 has-data-disabled:text-muted-foreground [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground",
        Row === "label" && "hover:bg-accent/50 has-data-disabled:hover:bg-transparent",
        className,
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate text-sm">{label}</span>
      {children && <div className="flex items-center gap-2">{children}</div>}
    </Row>
  );
}

/** A quiet round icon button; its label is the tooltip. */
export function IconButton({ label, children, ...props }: { label: string; children: ReactNode } & ComponentProps<typeof Button>) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="outline" size="icon" className="rounded-full before:rounded-full" aria-label={label} {...props} />}>{children}</TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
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
  const trigger: ReactElement = <Button variant="ghost" size="icon-sm" className="text-muted-foreground hover:bg-destructive/8 hover:text-destructive-foreground" aria-label={label} />;
  return (
    <AlertDialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
      <Tooltip>
        <TooltipTrigger render={<AlertDialogTrigger render={trigger} />}>
          <Trash2Icon />
        </TooltipTrigger>
        <TooltipPopup>{label}</TooltipPopup>
      </Tooltip>
      <AlertDialogPopup className="sm:row-start-1 sm:row-end-4 sm:self-center">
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

const DEPENDENT_SWITCHES = [
  ["images", "Images"],
  ["videos", "Videos"],
  ["other", "Other files"],
] as const;

/** Rows for a card: the media switch, then the rules it governs, indented under it. */
export function MediaControls({ policy, onChange }: { policy: MediaPolicy; onChange(policy: MediaPolicy): void }) {
  return (
    <>
      <SettingRow as="label" label="Save media">
        <Switch checked={policy.enabled} onCheckedChange={(enabled) => onChange({ ...policy, enabled })} />
      </SettingRow>
      {DEPENDENT_SWITCHES.map(([key, label]) => (
        <SettingRow key={key} as="label" label={label} className="ps-10">
          <Switch checked={policy[key]} disabled={!policy.enabled} onCheckedChange={(checked) => onChange({ ...policy, [key]: checked })} />
        </SettingRow>
      ))}
      <SettingRow as="label" label="Skip files larger than" className="ps-10">
        <NumberInput value={policy.maxMb} min={1} disabled={!policy.enabled} onCommit={(maxMb) => onChange({ ...policy, maxMb })}>
          <span className="text-muted-foreground text-sm">MB</span>
        </NumberInput>
      </SettingRow>
    </>
  );
}

function NumberInput({ value, onCommit, children, ...props }: { value: number; onCommit(value: number): void; children?: ReactNode } & Pick<ComponentProps<typeof NumberField>, "min" | "max" | "disabled">) {
  // Local so the field can be typed in; on commit it shows the saved value until a save lands, as the switches do.
  const [typed, setTyped] = useState<number | null>(value);
  useEffect(() => setTyped(value), [value]);
  return (
    <NumberField
      className="w-auto flex-row items-center"
      size="sm"
      value={typed}
      onValueChange={setTyped}
      onValueCommitted={(next) => {
        setTyped(value);
        if (next != null && next !== value) onCommit(next);
      }}
      {...props}
    >
      <NumberFieldGroup className="w-16">
        <NumberFieldInput className="text-end tabular-nums" onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
      </NumberFieldGroup>
      {children}
    </NumberField>
  );
}

/** Rows for a card: a plugin's settings page from its declaration. onChange gets the one value that changed. */
export function Fields({ fields, values, onChange }: { fields: SettingField[]; values: Settings; onChange(values: Settings): void }) {
  return fields.map((f) => {
    const value = values[f.key] ?? f.default;
    const set = (next: Settings[string]) => next !== value && onChange({ [f.key]: next });
    return (
      <SettingRow key={f.key} as="label" label={f.label}>
        {f.type === "switch" ? (
          <Switch checked={value as boolean} onCheckedChange={set} />
        ) : f.type === "select" ? (
          <Select size="compact" value={value as string} onValueChange={set}>
            <SelectTrigger aria-label={f.label} />
            <SelectContent>
              {f.options.map((o, i) => (
                <SelectItem key={o.value} value={o.value} index={i}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : f.type === "number" ? (
          <NumberInput value={value as number} min={f.min} max={f.max} onCommit={set} />
        ) : (
          // Keyed by the saved value, so a save that lands replaces what was typed.
          <Input key={value as string} size="sm" className="w-48" defaultValue={value as string} onBlur={(e) => set(e.target.value)} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
        )}
      </SettingRow>
    );
  });
}
