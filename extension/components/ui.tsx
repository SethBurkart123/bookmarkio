import { LoaderCircleIcon } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { logoOf } from "../../ui/logos";

export const cn = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

export const FIELD =
  "w-full rounded-[10px] border border-input bg-background px-3 outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-muted-foreground/80 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/15";

type Variant = "primary" | "secondary" | "ghost" | "brand" | "success";

const VARIANTS: Record<Variant, string> = {
  primary: "bg-primary text-primary-foreground shadow-[0_1px_2px_rgb(0_0_0/0.12),inset_0_1px_0_rgb(255_255_255/0.08)] hover:bg-primary/90",
  brand: "bg-brand text-white shadow-[0_1px_2px_rgb(0_0_0/0.12),inset_0_1px_0_rgb(255_255_255/0.15)] hover:bg-brand/90",
  secondary: "border border-input bg-card text-foreground shadow-[0_1px_1px_rgb(0_0_0/0.03)] hover:bg-accent",
  ghost: "text-muted-foreground hover:bg-accent hover:text-foreground",
  success: "bg-success/12 text-success-foreground",
};

export function Button({ variant = "primary", size = "md", busy, className, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: "sm" | "md" | "lg";
  busy?: boolean;
}) {
  return (
    <button
      {...props}
      disabled={props.disabled || busy}
      className={cn(
        "relative inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-[10px] font-medium transition-[background-color,transform,opacity] duration-150 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
        size === "sm" ? "h-7 px-2.5 text-[12.5px]" : size === "lg" ? "h-11 px-5 text-[14px]" : "h-9 px-3.5 text-[13px]",
        VARIANTS[variant],
        variant === "success" && "disabled:opacity-100",
        className,
      )}
    >
      {busy && <LoaderCircleIcon className="animate-spin" />}
      {children}
    </button>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange(next: boolean): void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full p-0.5 transition-colors duration-200 disabled:opacity-50",
        checked ? "bg-brand" : "bg-foreground/15",
      )}
    >
      <span className={cn("size-[18px] rounded-full bg-white shadow-[0_1px_3px_rgb(0_0_0/0.25)] transition-transform duration-200 ease-[var(--ease-out)]", checked && "translate-x-4")} />
    </button>
  );
}

/** The Bookmarkio ribbon mark (brand/final/mark.svg). */
export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 120 120" aria-hidden className={cn("size-5 shrink-0", className)} fill="currentColor">
      <path d="M34 14h52v8l-52 16z" />
      <path d="M34 43l52-16v73l-26-18-26 18z" />
    </svg>
  );
}

const X_LOGO = "M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z";

/** A platform's own mark where we have one, else its favicon, else its initial. */
export function PlatformMark({ id, name, site, className }: { id: string; name: string; site?: string; className?: string }) {
  const host = site ? URL.parse(site.replace(/\*\./, "").replace(/^\*:/, "https:"))?.hostname : undefined;
  const logo = id === "x" ? { path: X_LOGO, color: "currentColor" } : host ? logoOf(host) : undefined;
  return (
    <span className={cn("relative grid size-9 shrink-0 place-items-center overflow-hidden rounded-[10px] border border-border bg-card shadow-[0_1px_2px_rgb(0_0_0/0.04)]", className)}>
      {logo ? (
        <svg viewBox="0 0 24 24" aria-hidden className="size-[18px]" fill={logo.color}>
          <path d={logo.path} />
        </svg>
      ) : (
        <>
          <span className="font-semibold text-[13px] text-muted-foreground">{name[0]}</span>
          {host && <img src={`https://${host}/favicon.ico`} alt="" className="absolute inset-2 size-5 rounded-sm bg-card" onError={(e) => e.currentTarget.remove()} />}
        </>
      )}
    </span>
  );
}

export function Dot({ tone }: { tone: "ok" | "warn" | "off" | "busy" }) {
  return (
    <span
      className={cn(
        "inline-block size-2 shrink-0 rounded-full",
        tone === "ok" && "bg-success shadow-[0_0_0_3px_color-mix(in_oklab,var(--success)_18%,transparent)]",
        tone === "warn" && "bg-warning shadow-[0_0_0_3px_color-mix(in_oklab,var(--warning)_20%,transparent)]",
        tone === "off" && "bg-foreground/25",
        tone === "busy" && "animate-pulse-ring bg-brand",
      )}
    />
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] border border-border border-b-2 bg-card px-1 font-medium font-sans text-[11px] text-muted-foreground">{children}</kbd>;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** "Bookmarks, Likes and Reposts". */
export const listOf = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** The host a plugin's first match pattern names, for showing where it runs. */
export const siteOf = (matches: string[]) => matches[0]?.match(/^[^:]+:\/\/(?:\*\.)?([^/]+)/)?.[1];
