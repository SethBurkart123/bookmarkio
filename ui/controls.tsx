import type { LucideIcon } from "lucide-react";
import { Trash2Icon } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useState, type ComponentProps, type ReactElement, type ReactNode } from "react";
import type { MediaPolicy, SettingField, Settings } from "../src/contracts.ts";
import { useCaps, type ActionId } from "./shortcuts.ts";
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
import { Button } from "@/components/fluid/button";
import { Card } from "@/components/fluid/card";
import { Input } from "@/components/fluid/input";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "@/components/ui/number-field";
import { ScrollArea } from "@/components/fluid/scroll-area";
import { Switch } from "@/components/fluid/switch";
import { Tooltip } from "@/components/fluid/tooltip";
import { spring } from "@/lib/springs";
import { cn } from "@/lib/utils";

const SHOWN = { opacity: 1, scale: 1, filter: "blur(0px)" };
const HIDDEN = { opacity: 0, scale: 0.6, filter: "blur(4px)" };
const enter = { type: "tween", duration: spring.fast.duration, ease: "easeOut" } as const;
const leave = { type: "tween", ...spring.fast.exit, ease: "easeIn" } as const;

/** Two glyphs crossfading in one cell, so the slot never resizes; a screen reader hears "Copied". */
export function SwapIcon({ from: From, to: To, copied }: { from: LucideIcon; to: LucideIcon; copied: boolean }) {
  return (
    <span className="grid" aria-live="polite">
      <motion.span className="col-start-1 row-start-1 flex" initial={false} animate={copied ? HIDDEN : SHOWN} transition={copied ? leave : enter}>
        <From />
      </motion.span>
      <motion.span className="col-start-1 row-start-1 flex" initial={false} animate={copied ? SHOWN : HIDDEN} transition={copied ? enter : leave}>
        <To />
      </motion.span>
      <span className="sr-only">{copied && "Copied"}</span>
    </span>
  );
}

/** A settings pane: a header (icon tile, title, an optional line under it, actions) that scrolls with the settings. */
/** A settings page: its header (an icon in a tile, or `avatar` standing on its own) and its sections. */
export function Pane({ icon, avatar, title, meta, actions, children }: { icon?: ReactNode; avatar?: ReactNode; title: string; meta?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <ScrollArea className="min-h-0 flex-1" viewportClassName="overscroll-contain">
      <header className="flex shrink-0 flex-wrap items-center gap-3 px-6 pt-6 pb-4 max-sm:px-4 max-sm:pt-1 sm:pe-16">
        {avatar ?? <span className="grid size-10 shrink-0 place-items-center rounded-xl border bg-card shadow-xs/5 *:size-5! [&>svg]:text-muted-foreground">{icon}</span>}
        <div className="grid min-w-40 flex-1 grid-cols-1 justify-items-start gap-0.5 *:max-w-full">
          <h2 className="truncate font-semibold text-lg leading-6">{title}</h2>
          {meta}
        </div>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </header>
      <div className="grid gap-8 px-6 pt-4 pb-8 max-sm:px-4">{children}</div>
    </ScrollArea>
  );
}

/** A titled card of rows; the rows' dividers run its full width. */
export function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="grid gap-2">
      <div data-setting={title} className="flex h-7 items-center justify-between rounded-lg ps-1">
        <h3 className="font-medium text-muted-foreground text-sm">{title}</h3>
        {action}
      </div>
      <Card className="min-h-0 divide-y overflow-hidden rounded-xl border pb-0">{children}</Card>
    </section>
  );
}

/** A settings row: an optional icon and the label on the left, the control on the right. As a label, the whole row drives its control. */
export function SettingRow({ label, icon, as: Row = "div", className, children, searchOptions }: { searchOptions?: string; label: ReactNode; icon?: ReactNode; as?: "div" | "label"; className?: string; children?: ReactNode }) {
  return (
    <Row
      data-setting={typeof label === "string" ? label : ""}
      data-setting-options={searchOptions}
      className={cn(
        "flex min-h-12 items-center gap-3 px-4 py-2 has-data-disabled:text-muted-foreground [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground",
        Row === "label" && "hover:bg-hover has-data-disabled:hover:bg-transparent",
        className,
      )}
    >
      {icon}
      <span data-setting-label="" className="min-w-0 flex-1 truncate text-sm">{label}</span>
      {children && <div className="flex items-center gap-2">{children}</div>}
    </Row>
  );
}

/** A settings row that is a switch: label left, track right, a click anywhere on it toggles. */
export function SwitchRow({ icon, className, ...props }: { icon?: ReactNode } & ComponentProps<typeof Switch>) {
  return (
    <div data-setting={typeof props.label === "string" ? props.label : ""} className="relative [&>svg]:pointer-events-none [&>svg]:absolute [&>svg]:start-4 [&>svg]:top-1/2 [&>svg]:z-20 [&>svg]:size-4 [&>svg]:-translate-y-1/2 [&>svg]:text-muted-foreground">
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
export function Confirm({ label, action, question, description, onConfirm, text }: { label: string; action?: ActionId; question: string; description?: string; onConfirm(): void | Promise<unknown>; /** A worded button in place of the bin icon. */ text?: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const confirm = () => {
    setBusy(true);
    return Promise.resolve(onConfirm()).finally(() => {
      setBusy(false);
      setOpen(false);
    });
  };
  const trigger: ReactElement = text ? <Button variant="ghost" size="compact" className="hover:text-destructive-foreground" /> : <Button variant="ghost" size="icon-compact" className="hover:text-destructive-foreground" aria-label={label} />;
  return (
    <AlertDialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
      <Tooltip content={label} shortcut={useCaps(action, true)}>
        <AlertDialogTrigger render={trigger}>{text ?? <Trash2Icon />}</AlertDialogTrigger>
      </Tooltip>
      <ConfirmPopup question={question} description={description} busy={busy}>
        <Button variant="destructive" loading={busy} onClick={confirm}>
          {label}
        </Button>
      </ConfirmPopup>
    </AlertDialog>
  );
}

/** An AlertDialog's popup, centred: the question, a line under it, then Cancel and the given action. */
export function ConfirmPopup({ question, description, busy, children }: { question: string; description?: string; busy?: boolean; children: ReactNode }) {
  return (
    <AlertDialogPopup className="sm:row-start-1 sm:row-end-4 sm:self-center">
      <AlertDialogHeader>
        <AlertDialogTitle>{question}</AlertDialogTitle>
        {description && <AlertDialogDescription>{description}</AlertDialogDescription>}
      </AlertDialogHeader>
      <AlertDialogFooter>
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

type Field<T extends SettingField["type"]> = Extract<SettingField, { type: T }>;
type Commit = (values: Settings) => void;

/** Rows for a card: a plugin's settings page from its declaration. onChange gets the one value that changed. */
export function Fields({ fields, values, onChange }: { fields: SettingField[]; values: Settings; onChange: Commit }) {
  return fields.map((f) => {
    switch (f.type) {
      case "select":
        return <SelectSetting key={f.key} field={f} value={String(values[f.key] ?? f.default)} onChange={onChange} />;
      case "boolean": {
        const on = (values[f.key] ?? f.default) === true;
        return <SwitchRow key={f.key} label={f.label} checked={on} onToggle={() => onChange({ [f.key]: !on })} />;
      }
      case "number":
        return <NumberSetting key={f.key} field={f} value={Number(values[f.key] ?? f.default)} onChange={onChange} />;
      case "text":
        return <TextSetting key={f.key} field={f} value={String(values[f.key] ?? f.default)} onChange={onChange} />;
    }
  });
}

function SelectSetting({ field: f, value, onChange }: { field: Field<"select">; value: string; onChange: Commit }) {
  return (
    <SettingRow as="label" label={f.label} searchOptions={f.options.map((o) => o.label).join("\n")}>
      <Select size="compact" value={value} onValueChange={(next) => next && next !== value && onChange({ [f.key]: next })}>
        <SelectTrigger aria-label={f.label} />
        <SelectContent>
          {f.options.map((o, i) => (
            <SelectItem key={o.value} value={o.value} index={i}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingRow>
  );
}

/** Typed in locally and saved on commit (Enter, or leaving the field); until a save lands it shows the saved value, as the switches do. */
function NumberSetting({ field: f, value, onChange }: { field: Field<"number">; value: number; onChange: Commit }) {
  const [draft, setDraft] = useState<number | null>(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <SettingRow as="label" label={f.label}>
      <NumberField
        className="w-auto flex-row items-center"
        size="sm"
        min={f.min}
        max={f.max}
        step={f.step}
        value={draft}
        onValueChange={setDraft}
        onValueCommitted={(next) => {
          setDraft(value);
          if (next != null && next !== value) onChange({ [f.key]: next });
        }}
      >
        <NumberFieldGroup className="w-24">
          <NumberFieldInput aria-label={f.label} className="text-end tabular-nums" onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
        </NumberFieldGroup>
      </NumberField>
    </SettingRow>
  );
}

function TextSetting({ field: f, value, onChange }: { field: Field<"text">; value: string; onChange: Commit }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    const next = draft.trim();
    setDraft(next);
    if (next !== value) onChange({ [f.key]: next });
  };
  return (
    <SettingRow as="label" label={f.label}>
      <Input
        size="compact"
        className="w-56"
        aria-label={f.label}
        placeholder={f.placeholder}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          else if (e.key === "Escape") {
            e.stopPropagation(); // closes the field, not the settings dialog
            setDraft(value);
            e.currentTarget.blur();
          }
        }}
      />
    </SettingRow>
  );
}
