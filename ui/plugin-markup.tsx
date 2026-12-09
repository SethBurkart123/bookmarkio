import { useCallback, type ComponentProps, type RefCallback } from "react";
import type { PluginNode } from "../src/plugin-ui";

type Props = Omit<ComponentProps<"div">, "ref"> & {
  html: string;
  inline?: boolean;
  ref?: RefCallback<HTMLDivElement>;
};

export function PluginMarkup({ html, inline, ref, onClick, ...props }: Props) {
  const mount = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    if (html.includes("data-plugin-style")) {
      for (const node of el.querySelectorAll<HTMLElement>("[data-plugin-style]")) {
        try {
          const [kind, style] = JSON.parse(node.dataset.pluginStyle!);
          for (const [property, value] of Object.entries(pluginStyles(kind, style))) {
            if (value !== undefined) node.style.setProperty(property, typeof value === "number" ? value + "px" : value);
          }
        } catch { /* Ignore malformed third-party markup. */ }
      }
    }
    if (ref) return ref(el as HTMLDivElement) ?? (() => { ref(null); });
  }, [html, ref]);
  const Tag = inline ? "span" : "div";
  return <Tag {...props} ref={mount} onClick={e => {
    const button = (e.target as Element).closest<HTMLButtonElement>("button.thread-toggle");
    const list = button?.nextElementSibling;
    if (button && list instanceof HTMLElement && list.classList.contains("thread-list")) {
      list.hidden = !list.hidden;
      button.setAttribute("aria-expanded", String(!list.hidden));
      if (button.parentElement?.classList.contains("thread-more")) {
        button.hidden = true;
        list.querySelector<HTMLElement>("a, button")?.focus();
      }
    }
    onClick?.(e);
  }} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Map the shared style vocabulary to individual browser style properties. */
function pluginStyles(kind: PluginNode["kind"], s: NonNullable<PluginNode["style"]> = {}) {
  const layout = kind === "row" || kind === "column";
  const tone = { default: "foreground", muted: "muted-foreground", accent: "brand", positive: "tag-green", negative: "tag-red" };
  const styles: Record<string, string | number | undefined> = {
    "font-family": s.monospace ? "var(--font-mono)" : undefined, "overflow-x": s.scrollX ? "auto" : undefined,
    transform: Number.isFinite(s.translateY) ? `translateY(${s.translateY}px)` : undefined,
    "margin-inline": s.marginX, "margin-bottom": s.marginBottom, "margin-top": s.marginTop, "margin-left": s.pushEnd ? "auto" : undefined, "padding-inline": s.paddingX,
    "align-self": s.anchor === "center" ? "center" : s.anchor ? "end" : undefined,
    "justify-self": s.anchor === "center" ? "center" : s.anchor === "bottom-left" ? "start" : s.anchor === "bottom-right" ? "end" : undefined,
    display: layout ? "flex" : kind === "overlay" ? "grid" : undefined,
    "flex-direction": layout ? kind : undefined, gap: s.gap, padding: s.padding, width: s.fullWidth ? "100%" : s.width, height: s.height,
    "max-height": s.maxHeight, "font-style": s.italic ? "italic" : undefined, "max-width": s.maxWidth, "border-radius": s.radius, "font-size": s.fontSize, "line-height": s.lineHeight?.toString(), "font-weight": s.weight?.toString(),
    "align-items": s.align, "justify-content": s.justify === "between" ? "space-between" : s.justify,
    "flex-wrap": s.wrap ? "wrap" : undefined, "flex-grow": s.grow ? "1" : undefined, "object-fit": s.fit,
    border: s.border ? "1px solid var(--border)" : undefined, color: s.tone === 'inherit' ? 'inherit' : s.tone && 'var(--' + tone[s.tone] + ')',
    background: s.background === "paper" ? "white" : s.background === "scrim" ? "rgb(0 0 0 / .65)" : s.background && ({card: "var(--card)", muted: "var(--muted)", accent: "var(--accent)"} as const)[s.background], "aspect-ratio": s.aspect?.toString(),
  };
  if (s.lines) Object.assign(styles, {display: "-webkit-box", "-webkit-line-clamp": String(s.lines), "-webkit-box-orient": "vertical", overflow: "hidden"});
  return styles;
}
