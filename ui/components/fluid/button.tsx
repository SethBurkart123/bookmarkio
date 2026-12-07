"use client";

import {
  cloneElement,
  forwardRef,
  isValidElement,
  type ButtonHTMLAttributes,
  type ReactElement,
  type ReactNode,
} from "react";
import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import type { IconComponent } from "@/lib/icon-context";
import { cn } from "@/lib/utils";
import { omit } from "@/lib/omit";
import { useShape } from "@/lib/shape-context";
import { useSizeVariant } from "@/lib/size-context";
import { ariaKeyShortcuts } from "@/lib/key-cap";

const buttonVariants = cva(
  [
    // whitespace-nowrap: a label never breaks onto 2 lines. It also makes
    // the label the button's narrowest width, so a tight row moves the
    // button (or overflows) instead of squeezing it.
    "group relative isolate inline-flex items-center justify-center outline-none cursor-pointer select-none whitespace-nowrap",
    "transition-colors duration-80",
    // A loading button is disabled too, but stays at full strength: aria-busy
    // marks it as working, not unavailable.
    "disabled:not-aria-busy:opacity-64 disabled:pointer-events-none",
    // bookmarkest: coss skin — focus ring, quieter svg
    "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background [&_svg:not([class*='opacity-'])]:opacity-80",
  ],
  {
    variants: {
      variant: {
        // bookmarkest: coss skin — label colours
        primary: "text-primary-foreground",
        secondary: "text-secondary-foreground",
        tertiary: "text-foreground",
        ghost: "text-foreground",
        // Tailwind reds, with their values as fallbacks for projects that
        // haven't emitted them. A red-500 wash in both themes under a
        // red-700 label (light) or a red-400 label (dark).
        destructive: "text-white",
      },
      // The two-step size ladder shared by every control — see /docs/sizes.
      // default = 36px control height, compact = 28px for dense surfaces.
      size: {
        default: "h-9 px-4 text-[length:var(--fs-body,13px)] leading-[var(--lh-body,20px)] gap-1.5",
        compact: "h-7 px-3 text-[length:var(--fs-body-compact,12px)] leading-[var(--lh-body-compact,18px)] gap-1",
        icon: "h-9 w-9 p-0 [&_svg]:h-4 [&_svg]:w-4",
        "icon-compact": "h-7 w-7 p-0 [&_svg]:h-3.5 [&_svg]:w-3.5",
      },
      iconLeft: { true: "" },
      iconRight: { true: "" },
    },
    // An icon sits 4px closer to its edge than text does: 12px default and
    // 8px compact, against the 16px / 12px base padding.
    compoundVariants: [
      { size: "compact", iconLeft: true, className: "pl-2" },
      { size: "default", iconLeft: true, className: "pl-3" },
      { size: "compact", iconRight: true, className: "pr-2" },
      { size: "default", iconRight: true, className: "pr-3" },
    ],
    defaultVariants: {
      variant: "primary",
      size: "default",
    },
  }
);

type ButtonSizeCanonical = "default" | "compact" | "icon" | "icon-compact";

/** Public size values: the canonical two-size scale plus the pre-sizes-system
 *  aliases, kept so existing call sites keep compiling. Aliases resolve onto
 *  the canonical ladder (sm → compact; md/lg → default). */
type ButtonSize =
  | ButtonSizeCanonical
  | "sm"
  | "md"
  | "lg"
  | "icon-sm"
  | "icon-lg";

const legacySizeAliases: Partial<Record<ButtonSize, ButtonSizeCanonical>> = {
  sm: "compact",
  md: "default",
  lg: "default",
  "icon-sm": "icon-compact",
  "icon-lg": "icon",
};

interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    Omit<VariantProps<typeof buttonVariants>, "size"> {
  /** Omitted, the button follows the surrounding SizeProvider (default 36px,
   *  compact 28px). Legacy sm/md/lg values still resolve. */
  size?: ButtonSize;
  /** When true, the given single React-element child becomes the rendered element (slot-style). */
  asChild?: boolean;
  /** Base UI's spelling of `asChild`: the element to render as, with the
   *  button's children as its label. Accepted so code written either way
   *  works, including the shadcn CLI's asChild-to-render rewrite in Base UI
   *  projects. */
  render?: ReactElement;
  /** Accepted for Base UI parity and ignored: the button already knows
   *  whether it renders a native button. */
  nativeButton?: boolean;
  loading?: boolean;
  leadingIcon?: IconComponent;
  trailingIcon?: IconComponent;
  /** A keyboard shortcut shown at the right end as key caps ("⌘↵",
   *  ["Ctrl", "Enter"]), spaced like a trailing icon. Shows only: bind the
   *  keys yourself. */
  shortcut?: string | readonly string[];
  /** Force the visual pressed/held state. Useful when the button drives an
   *  external open piece of UI (a popover, dropdown, etc.) so it reads as
   *  engaged while the menu is showing. */
  active?: boolean;
}

/* bookmarkest: coss skin — each variant's border, fill, shadow and before:
   edge, on the surface layer. Pressing still shrinks the surface 1px per side
   (inset-0 → inset-px), Fluid's press. */
const highlight =
  "group-enabled:inset-shadow-[0_1px_--theme(--color-white/16%)] group-active:inset-shadow-[0_1px_--theme(--color-black/8%)] shadow-xs group-active:shadow-none group-disabled:shadow-none";
const edge =
  "border-input bg-popover not-dark:bg-clip-padding shadow-xs/5 group-active:shadow-none group-disabled:shadow-none before:shadow-[0_1px_--theme(--color-black/4%)] group-active:before:shadow-none group-disabled:before:shadow-none dark:bg-input/32 dark:before:shadow-[0_-1px_--theme(--color-white/6%)] dark:group-active:before:shadow-[0_-1px_--theme(--color-white/2%)] dark:group-disabled:before:shadow-[0_-1px_--theme(--color-white/2%)]";
const bgVariants: Record<string, string> = {
  primary: `border-primary bg-primary shadow-primary/24 group-hover:bg-primary/90 ${highlight}`,
  secondary: "border-transparent bg-secondary group-hover:bg-secondary/90 group-active:bg-secondary/80",
  tertiary: `${edge} group-hover:bg-accent/50 dark:group-hover:bg-input/64`,
  ghost: "border-transparent group-hover:bg-accent group-active:bg-accent",
  destructive: `border-destructive bg-destructive shadow-destructive/24 group-hover:bg-destructive/90 ${highlight}`,
};

/* A loading button's fill: each variant above minus its group-hover: and
   group-active: overrides, so it holds the rest colors while the pointer is
   still over the button that was just clicked. */
const loadingBgVariants: Record<string, string> = Object.fromEntries(
  Object.entries(bgVariants).map(([variant, classes]) => [
    variant,
    classes
      .split(" ")
      .filter((c) => !c.includes("group-hover:") && !c.includes("group-active:"))
      .join(" "),
  ])
);

/* Forced-active (`active` prop): the hover/pressed fill held at full size. */
const activeBgVariants: Record<string, string> = {
  primary: `${bgVariants.primary} bg-primary/90`,
  secondary: `${bgVariants.secondary} bg-secondary/90`,
  tertiary: `${bgVariants.tertiary} bg-accent/50 dark:bg-input/64`,
  ghost: `${bgVariants.ghost} bg-accent`,
  destructive: `${bgVariants.destructive} bg-destructive/90`,
};

const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant,
      size,
      asChild = false,
      render,
      loading = false,
      leadingIcon: LeadingIcon,
      trailingIcon: TrailingIcon,
      shortcut,
      active = false,
      disabled,
      children,
      style,
      ...rest
    },
    ref
  ) => {
    // nativeButton is accepted for Base UI parity and ignored (see its doc).
    const props = omit(rest, ["nativeButton"]);

    // asChild: the user's element becomes the root while the button's internal
    // structure (bg layer, content wrapper, spinner, icons) survives as its
    // children — the element's own children become the label. We clone the
    // element directly instead of routing through ButtonPrimitive's `render`:
    // Base UI would bolt button semantics (role="button", Space activation)
    // onto e.g. a link, where plain-link output is wanted.
    // `render` is the same thing written the Base UI way, and takes the same
    // path: its element is the root and the children, when given, are the
    // label (otherwise the element keeps its own).
    type SlotElement = ReactElement<{
      children?: ReactNode;
      className?: string;
      style?: React.CSSProperties;
      ref?: React.Ref<HTMLButtonElement>;
    }>;
    const asChildElement =
      render && isValidElement(render)
        ? children === undefined
          ? (render as SlotElement)
          : cloneElement(render as SlotElement, undefined, children)
        : asChild && isValidElement(children)
          ? (children as SlotElement)
          : null;
    const label = asChildElement ? asChildElement.props.children : children;
    // Resolve the size: explicit prop (legacy aliases mapped onto the
    // canonical ladder) > surrounding SizeProvider > default.
    const contextSize = useSizeVariant();
    const resolvedSize: ButtonSizeCanonical = size
      ? legacySizeAliases[size] ?? (size as ButtonSizeCanonical)
      : contextSize === "compact"
        ? "compact"
        : "default";
    const isIconOnly = resolvedSize === "icon" || resolvedSize === "icon-compact";
    const isCompact =
      resolvedSize === "compact" || resolvedSize === "icon-compact";
    const iconSize = isCompact ? 14 : 16;
    const hasShortcut = !isIconOnly && shortcut != null && shortcut.length > 0;
    // bookmarkest: coss skin — a quiet key hint; ms-auto sends it to the end of a stretched button.
    // Hidden from assistive tech: the shortcut reaches it as aria-keyshortcuts.
    const shortcutCaps = hasShortcut ? (
      <kbd aria-hidden className="ms-auto font-sans text-xs opacity-64">{[shortcut].flat().join("")}</kbd>
    ) : null;
    const shape = useShape();
    // The trigger of an open popup holds the pressed look: the pointer has
    // left it for the popup, so :hover and :active can't. A dialog is not
    // such a popup: it covers its trigger rather than hanging from it.
    const expanded = (props as { "aria-expanded"?: boolean | "true" | "false" })["aria-expanded"];
    const haspopup = (props as { "aria-haspopup"?: unknown })["aria-haspopup"];
    const held =
      active ||
      (!!haspopup && haspopup !== "dialog" && (expanded === true || expanded === "true"));
    const bgClass = held
      ? activeBgVariants[variant ?? "primary"]
      : loading
        ? loadingBgVariants[variant ?? "primary"]
        : bgVariants[variant ?? "primary"];

    const internals = (
      <>
        <span
          aria-hidden
          className={cn(
            // bookmarkest: coss skin — bordered surface with a before: edge layer
            "absolute inset-0 group-active:inset-px rounded-[inherit] border before:pointer-events-none before:absolute before:inset-0 before:rounded-[inherit] transition-[inset,box-shadow,background-color] [transition-duration:180ms,180ms,80ms] [transition-timing-function:cubic-bezier(0.23,1,0.32,1),cubic-bezier(0.23,1,0.32,1),ease] group-active:[transition-duration:80ms,80ms,80ms]",
            bgClass
          )}
        />
        {/* bookmarkest: stretches with the button and takes its justify, so `w-full justify-start` puts the label left and the key hint right */}
        <span className="relative inline-flex flex-1 items-center justify-[inherit] gap-[inherit]">
          {loading ? (
            <>
              <span className="flex items-center justify-center gap-[inherit] opacity-0">
                {LeadingIcon && !isIconOnly && (
                  <LeadingIcon size={iconSize} strokeWidth={2} />
                )}
                {label}
                {TrailingIcon && !isIconOnly && (
                  <TrailingIcon size={iconSize} strokeWidth={2} />
                )}
                {shortcutCaps}
              </span>
              <span className="absolute inset-0 flex items-center justify-center">
                {/* Two arcs on one eased lap per second: they stretch while
                    turning fast and shrink back into 2 dots as they settle.
                    The offset moves half the growth so both ends move. The
                    dashes sit at 25% and 75% of the path so neither crosses
                    its start: a dash split there gets 2 extra caps and draws
                    1.5px too long. rotate(-90) puts the dots back at 3 and
                    9 o'clock. The 0.01 dash (not 0) keeps Safari drawing
                    the round caps as dots. */}
                <svg width={iconSize} height={iconSize} viewBox="0 0 16 16" fill="none">
                  <g className="origin-center [transform-box:fill-box] animate-[spinner-turn_1s_cubic-bezier(0.65,0,0.35,1)_infinite] motion-reduce:[animation-duration:2s]">
                    <circle
                      cx="8"
                      cy="8"
                      r="6.25"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      pathLength="100"
                      transform="rotate(-90 8 8)"
                      className="animate-[spinner-breathe_1s_cubic-bezier(0.65,0,0.35,1)_infinite] motion-reduce:[animation-duration:2s]"
                    />
                  </g>
                </svg>
              </span>
            </>
          ) : isIconOnly ? (
            <span className="[&_svg]:stroke-[1.5] [&_svg]:transition-[stroke-width] [&_svg]:duration-80 group-hover:[&_svg]:stroke-[2]">
              {label}
            </span>
          ) : (
            <>
              {LeadingIcon && (
                <LeadingIcon
                  size={iconSize}
                  strokeWidth={1.5}
                  className="transition-[stroke-width] duration-80 group-hover:stroke-[2]"
                />
              )}
              {/* text-box only applies to block containers, so the trim lives
                  on the label span (a blockified flex item), not the flex root.
                  The button's height is fixed (h-*), so this doesn't change
                  layout — it just centers the cap-to-baseline box optically. */}
              <span className="[text-box:trim-both_cap_alphabetic]">{label}</span>
              {TrailingIcon && (
                <TrailingIcon
                  size={iconSize}
                  strokeWidth={1.5}
                  className="transition-[stroke-width] duration-80 group-hover:stroke-[2]"
                />
              )}
              {shortcutCaps}
            </>
          )}
        </span>
      </>
    );

    const rootClassName = cn(
      buttonVariants({
        variant,
        size: resolvedSize,
        iconLeft: !isIconOnly && !!LeadingIcon,
        // Key caps at the end take a trailing icon's tighter padding.
        iconRight: !isIconOnly && (!!TrailingIcon || hasShortcut),
      }),
      shape.button,
      className
    );

    if (asChildElement) {
      const childProps = asChildElement.props;
      return cloneElement(
        asChildElement,
        {
          ...props,
          ref,
          className: cn(rootClassName, childProps.className),
          style: { ...style, ...childProps.style },
        },
        internals
      );
    }

    return (
      <ButtonPrimitive
        // Base UI's `ButtonPrimitive` forwards to an HTMLButtonElement;
        // keep the public ref type narrow so consumers see the right type.
        ref={ref as React.Ref<HTMLButtonElement>}
        className={rootClassName}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        aria-keyshortcuts={hasShortcut ? ariaKeyShortcuts(shortcut) : undefined}
        style={style}
        {...props}
      >
        {internals}
      </ButtonPrimitive>
    );
  }
);

Button.displayName = "Button";

export { Button, buttonVariants };
export type { ButtonProps, ButtonSize };
