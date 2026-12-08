/** Serializable plugin content, rendered by both desktop and browser clients. */
export interface PluginNode {
  kind: "row" | "column" | "overlay" | "text" | "image" | "svg" | "video" | "audio" | "pdf" | "button" | "disclosure";
  children?: PluginNode[];
  text?: string;
  src?: string;
  poster?: string;
  svg?: string;
  alt?: string;
  className?: string;
  role?: "heading" | "time";
  action?: { kind: "link" | "image" | "play" | "refresh" | "replies"; url?: string; index?: number; galleryOrder?: number };
  style?: {
    fullWidth?: boolean; scrollX?: boolean; monospace?: boolean; translateY?: number;
    gap?: number; marginTop?: number; marginX?: number; marginBottom?: number; padding?: number; paddingX?: number; pushEnd?: boolean; width?: number; height?: number; maxWidth?: number; maxHeight?: number; italic?: boolean; radius?: number;
    border?: boolean; grow?: boolean; wrap?: boolean; align?: "start" | "center" | "end" | "stretch";
    justify?: "start" | "center" | "end" | "between"; background?: "card" | "muted" | "accent" | "paper" | "scrim";
    tone?: "inherit" | "default" | "muted" | "accent" | "positive" | "negative"; fontSize?: number; lineHeight?: number; weight?: number;
    anchor?: "center" | "bottom-left" | "bottom-right"; aspect?: number; fit?: "cover" | "contain"; lines?: number;
  };
}

/** Ignore absent optional pieces when composing a layout, e.g. a post with no image. */
export const nodes = (...children: (PluginNode | false | "" | null | undefined)[]): PluginNode[] =>
  children.filter((child): child is PluginNode => !!child);
export const label = (text: string, style?: PluginNode["style"]): PluginNode => ({ kind: "text", text, style });

export function linksToImage(href: string) {
  return /\.(avif|gif|jpe?g|png|webp)$/i.test(URL.parse(href, "http://localhost")?.pathname ?? "");
}
