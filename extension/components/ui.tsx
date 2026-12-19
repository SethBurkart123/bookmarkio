import { LoaderCircleIcon } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { BrandMark } from "../../ui/brand";
import { cn } from "../../ui/lib/utils";
import { logoOf } from "../../ui/logos";
import type { CatalogPlugin } from "../lib/capture";

export { cn };

/** The Bookmarkio ribbon, as the app draws it. */
export const Mark = ({ className }: { className?: string }) => <BrandMark className={cn("size-5 shrink-0", className)} />;

export const LINK = "text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground";

export const FIELD =
  "w-full rounded-xl border border-input bg-background px-3 text-sm outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground focus-within:border-ring";

const VARIANTS = {
  primary: "bg-primary text-primary-foreground hover:bg-primary/90",
  secondary: "border border-input bg-card text-foreground hover:bg-accent",
  ghost: "text-muted-foreground hover:bg-accent hover:text-foreground",
  done: "border border-input bg-card text-foreground [&_svg]:text-success",
};

export function Button({ variant = "primary", size = "md", busy, className, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: keyof typeof VARIANTS;
  size?: "sm" | "md" | "lg";
  busy?: boolean;
}) {
  return (
    <button
      {...props}
      disabled={props.disabled || busy}
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap font-medium text-sm transition-[background-color,color,opacity,transform] duration-150 active:scale-[0.98] disabled:pointer-events-none [&_svg]:size-3.5 [&_svg]:shrink-0",
        size === "sm" ? "h-7 rounded-lg px-2.5" : size === "lg" ? "h-10 rounded-xl px-4" : "h-8 rounded-lg px-3",
        variant !== "done" && "disabled:opacity-50",
        VARIANTS[variant],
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
      className={cn("inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors duration-200 disabled:opacity-50", checked ? "bg-brand" : "bg-foreground/15")}
    >
      <span className={cn("size-4 rounded-full bg-white shadow-sm transition-transform duration-200 ease-[var(--ease-out)]", checked && "translate-x-4")} />
    </button>
  );
}

const X_LOGO = { color: "currentColor", path: "M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z" };

/** The platform's own mark where the app has one. */
const markOf = (host: string) => (host === "x.com" || host.endsWith(".x.com") ? X_LOGO : logoOf(host));

/** The host a plugin's first match pattern names. */
export const siteOf = (plugin: CatalogPlugin) => plugin.matches[0]?.match(/^[^:]+:\/\/(?:\*\.)?([^/]+)/)?.[1];

/** A site's mark in a tile: its own logo where the app has one, else its favicon, else its initial. */
export function SiteMark({ host, name, favicon }: { host?: string; name: string; favicon?: string }) {
  const logo = host ? markOf(host) : undefined;
  const icon = favicon ?? (host && `https://${host}/favicon.ico`);
  return (
    <span className="relative grid size-8 shrink-0 place-items-center overflow-hidden rounded-lg border bg-card font-medium text-muted-foreground">
      {logo ? (
        <svg viewBox="0 0 24 24" aria-hidden className="size-4" fill={logo.color}>
          <path d={logo.path} />
        </svg>
      ) : (
        <>
          {name[0]?.toUpperCase()}
          {icon && <img src={icon} alt="" className="absolute inset-0 m-auto size-4 rounded-sm bg-card" onError={(e) => e.currentTarget.remove()} />}
        </>
      )}
    </span>
  );
}

/** A platform's tile, by the site it names (Mastodon's is joinmastodon.org) or else the one it runs on. */
export const PlatformMark = ({ plugin }: { plugin: CatalogPlugin }) => (
  <SiteMark host={(plugin.site && URL.parse(plugin.site)?.host) || siteOf(plugin)} name={plugin.name} />
);

/** A list of rows in one bordered card. */
export const Card = ({ children, className }: { children: ReactNode; className?: string }) => (
  <ul className={cn("divide-y overflow-hidden rounded-xl border bg-card", className)}>{children}</ul>
);

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="inline-flex h-6 min-w-6 items-center justify-center rounded-md border border-b-2 bg-card px-1.5 font-sans text-muted-foreground text-sm">{children}</kbd>;
}

/** "Bookmarks, Likes and Reposts". */
export const listOf = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** An error as one sentence: a failed fetch means the backend isn't running; the backend's own messages are already sentences. */
export const say = (e: unknown) => (e instanceof TypeError ? "Bookmarkio isn't reachable." : e instanceof Error ? e.message : String(e));
