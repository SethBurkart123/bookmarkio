import { parseHTML } from "linkedom";
import baseStyle from "../../ui/style.css" with { type: "text" };
import type { Html, Bookmark } from "../contracts";
import { linksToImage, type PluginNode } from "../plugin-ui";

type Style = NonNullable<PluginNode["style"]>;
function px(value?: string) {
  const m = value?.trim().match(/^(\d*\.?\d+)(px|rem)?$/);
  return m ? Number(m[1]) * (m[2] === "rem" ? 16 : 1) : undefined;
}

const textTags = new Set("a b code del em h1 h2 h3 h4 i label p pre small span strong time".split(" "));
const skip = new Set(["style", "script", "source", "track", "summary"]);
const alignments = { "flex-start": "start", "flex-end": "end", center: "center", stretch: "stretch", start: "start", end: "end" } as const;

function cssRules(css: string) {
  const { document } = parseHTML("<html></html>");
  const sheet = document.createElement("style");
  sheet.textContent = css;
  return Array.from(sheet.sheet!.cssRules) as CSSStyleRule[];
}
const commonRules = cssRules(baseStyle);
const pluginRules = new Map<string, CSSStyleRule[]>();

const recent = new Map<string, { markup: string; css: string; media: string; node: PluginNode }>();

/** Adapt installed markup-based plugins at the server boundary. Rune only receives native primitives. */
export function legacyView(markup: Html, bookmark: Bookmark, view: "card" | "detail", css = ""): PluginNode {
  const key = JSON.stringify([bookmark.id, view]);
  const media = JSON.stringify(bookmark.attachments.map(a => [a.url, a.path]));
  const previous = recent.get(key);
  if (previous?.markup === markup.value && previous.css === css && previous.media === media) return previous.node;
  const { document } = parseHTML('<html><body><div class="plugin-body"></div></body></html>');
  const root = document.querySelector(".plugin-body")!;
  root.setAttribute("data-view", view);
  root.innerHTML = markup.value;
  const styles = new Map<Element, Record<string, string>>();
  if (!pluginRules.has(css)) pluginRules.set(css, cssRules(css));
  for (const rule of [...commonRules, ...pluginRules.get(css)!]) {
    if (!rule.selectorText || /:(?:hover|focus|active|before|after)|::/.test(rule.selectorText)) continue;
    let matches;
    try { matches = document.querySelectorAll(rule.selectorText); } catch { continue; }
    for (const el of matches) {
      const style = styles.get(el) ?? {};
      for (let i = 0; i < rule.style.length; i++) {
        const key = rule.style[i]!;
        style[key] = rule.style.getPropertyValue(key);
      }
      styles.set(el, style);
    }
  }
  // Native layout may regroup grid cells into columns. Keep keyboard navigation in DOM order.
  let galleryOrder = 0;
  function convert(node: Node, inheritedSize = 16): PluginNode | undefined {
    if (node.nodeType === 3) {
      const text = node.textContent ?? "";
      return text.trim() || text === " " ? { kind: "text", text } : undefined;
    }
    if (node.nodeType !== 1) return;
    const el = node as HTMLElement;
    const tag = el.localName;
    const css = styles.get(el) ?? {};
    if (skip.has(tag) || css.display === "none" || el.hidden) return;
    if (tag === "br") return { kind: "text", text: "\n" };
    const attr = (key: string) => el.getAttribute(key) ?? undefined;
    const color = css.color ?? "";
    const background = css.background ?? "";
    const leading = css["line-height"];
    const lineHeight = leading?.endsWith("px") ? Number.parseFloat(leading) / (px(css["font-size"]) || 15) : Number(leading);
    const radius = css["border-radius"] ?? css["border-top-left-radius"];
    const round = radius?.match(/^(\d+(?:\.\d+)?)%$/);
    const shifted = css.transform?.match(/^translateY\((-?[\d.]+)px\)$/);
    const gaps = css.gap?.trim().split(/\s+/);
    const margins = css.margin?.trim().split(/\s+/);
    const negativePx = (n?: string) => n?.match(/^-\d+(?:\.\d+)?px$/) ? Number.parseFloat(n) : undefined;
    const style: Style = {
      marginX: negativePx(css["margin-left"] ?? margins?.[1]), marginBottom: negativePx(css["margin-bottom"] ?? margins?.[2]),
      fullWidth: css.width === "100%" || undefined,
      scrollX: (css["overflow-x"] === "auto" && css.display?.includes("flex")) || undefined,
      monospace: ["pre", "code", "kbd"].includes(tag) || css["font-family"]?.includes("mono") || undefined,
      translateY: shifted ? Number(shifted[1]) : undefined,
      lineHeight: Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight : undefined,
      paddingX: px(css["padding-left"]) !== px(css["padding-top"]) ? px(css["padding-left"]) : undefined,
      pushEnd: css["margin-left"] === "auto" || undefined,
      background: (background.includes("#000") && background.includes("transparent") || background.includes("0 0 0 /")) ? "scrim" : background.includes("--muted") ? "muted" : background.includes("--card") ? "card" : undefined,
      grow: Number(css["flex-grow"] ?? css.flex?.split(/\s+/)[0]) > 0 || undefined,
      gap: px(css["column-gap"] ?? gaps?.at(-1)), width: px(css.width), height: px(css.height),
      maxHeight: px(css["max-height"]), italic: css["font-style"] === "italic" || undefined, maxWidth: px(css["max-width"]), padding: px(css.padding ?? css["padding-top"]), radius: round && px(css.width) ? px(css.width)! * Number(round[1]) / 100 : px(radius),
      border: css.border && !css.border.startsWith("0") && css.border !== "none" ? true : undefined,
      fontSize: px(css["font-size"]), weight: px(css["font-weight"]) ?? (/^(b|strong)$/.test(tag) ? 600 : undefined),
      align: alignments[(css["align-items"] ?? css["place-items"]) as keyof typeof alignments],
      justify: css["justify-content"] === "space-between" ? "between" : (css["justify-content"] ?? css["place-items"]) === "center" ? "center" : undefined,
      wrap: css["flex-wrap"] === "wrap" || undefined,
      tone: color === "inherit" ? "inherit" : color.includes("muted-foreground") ? "muted" : color.includes("--foreground") ? "default" : (color.includes("brand") || color.includes("tag-blue")) ? "accent" : color.includes("red") ? "negative" : color.includes("green") ? "positive" : undefined,
      anchor: css.position === "absolute" ? css.bottom ? (css.right ? "bottom-right" : "bottom-left") : "center" : undefined,
      fit: css["object-fit"] === "contain" ? "contain" : css["object-fit"] === "cover" ? "cover" : undefined,
      lines: px(css["-webkit-line-clamp"]),
    };
    const [aw, ah = 1] = (css["aspect-ratio"] ?? "").split("/").map(Number);
    if (aw && ah) style.aspect = aw / ah;
    const props = { style, className: attr("class"), alt: attr("aria-label") ?? attr("alt") };
    if (tag === "svg") {
      const svg = el.cloneNode(true) as Element;
      for (const key of ["fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin"])
        if (!svg.hasAttribute(key) && css[key]) svg.setAttribute(key, css[key]!);
      return { ...props, kind: "svg", svg: svg.outerHTML };
    }
    const src = attr("src") ?? el.querySelector("source")?.getAttribute("src") ?? undefined;
    if (tag === "iframe" && el.classList.contains("files-pdf")) return { ...props, kind: "pdf", src, alt: attr("title") };
    if (tag === "img") {
      const index = bookmark.attachments.findIndex(a => a.url === src || (a.path && "/media/" + a.path === src));
      const interactive = !!src && !el.closest("a,[data-play],button") && !el.classList.contains("avatar") && (style.width ?? px(attr("width")) ?? 100) >= 64;
      if (!style.aspect && px(attr("width")) && px(attr("height"))) style.aspect = Number(attr("width")) / Number(attr("height"));
      return { ...props, kind: "image", src, action: interactive ? { kind: "image", url: src, index: index >= 0 ? index : undefined, galleryOrder: galleryOrder++ } : undefined };
    }
    if (tag === "video" || tag === "audio") return { ...props, kind: tag, src, poster: attr("poster"), action: { kind: "play", url: src } };
    const fontSize = style.fontSize ?? inheritedSize;
    const childNodes = Array.from(el.childNodes).flatMap(n =>
      n.nodeType === 1 && styles.get(n as Element)?.display === "contents" ? Array.from(n.childNodes) : [n]);
    const items = childNodes.flatMap(n => {
      const child = convert(n, fontSize);
      return child ? [{ node: child, css: styles.get(n as Element) ?? {} }] : [];
    });
    const children = items.map(i => i.node);
    const grid = css.display === "grid" && css["grid-template-columns"];
    // Avatar + content grids place a single avatar across two rows, with an optional full-width context above.
    if (grid && items.some(i => i.css["grid-column"] === "2")) {
      const gutter = items.filter(i => i.css["grid-column"] === "1").map(i => i.node);
      const content = items.filter(i => i.css["grid-column"] === "2").map(i => i.node);
      if (gutter.length && content.length) {
        const context = items.filter(i => i.css["grid-column"] !== "1" && i.css["grid-column"] !== "2").map(i => i.node);
        const row: PluginNode = { kind: "row", style: { gap: style.gap, align: "start" },
          children: [...gutter, { kind: "column", style: { grow: true, gap: 2 }, children: content }] };
        return { ...props, kind: "column", children: [...context, row] };
      }
    }
    // A two-column media grid can have a tall first tile spanning both rows.
    if (grid && grid.startsWith("repeat(2,") && items.length > 1 && (style.aspect || children.every(c => c.style?.aspect))) {
      const span = items[0]?.css["grid-row"] === "span 2";
      const tracks = [children.filter((_, i) => span ? i === 0 : i % 2 === 0),
        children.filter((_, i) => span ? i > 0 : i % 2 === 1)];
      return { ...props, kind: "row", children: tracks.map(cells => ({
        kind: "column", style: { grow: true, gap: style.gap },
        children: cells.map(cell => {
          const aspect = style.aspect ? style.aspect * cells.length / 2 : cell.style?.aspect;
          return { ...cell, style: { ...cell.style, aspect }, children: cell.children?.map(child =>
            child.kind === "image" || child.kind === "video" ? { ...child, style: { ...child.style, aspect } } : child) };
        }),
      })) };
    }
    // Some plugins blur the following media behind an empty <details> until its summary is pressed.
    const reveal = items.find(i => i.node.kind === "disclosure" && !i.node.children?.length);
    if (reveal && items.some(i => i.css.filter?.startsWith("blur("))) {
      return { ...props, kind: "disclosure", text: reveal.node.text, children: children.filter(n => n !== reveal.node) };
    }
    const action = attr("data-action");
    const play = attr("data-play");
    const href = tag === "a" ? attr("href") : undefined;
    const img = href && el.querySelector("img");
    const picture = img && !img.matches(".avatar, [data-play] img") &&
      (px(styles.get(img)?.width) ?? px(img.getAttribute("width") ?? undefined) ?? 100) >= 64 &&
      linksToImage(href) ? img : undefined;
    const photo = picture ? bookmark.attachments.findIndex(a =>
      a.type === "image" && (a.url === href || (a.path && "/media/" + a.path === href))) : -1;
    const intent: PluginNode["action"] = action === "refresh" || action === "replies" ? { kind: action }
      : play && /^\d+$/.test(play) ? { kind: "play", index: Number(play) }
      : picture ? { kind: "image", url: picture.getAttribute("src") ?? href, index: photo >= 0 ? photo : undefined, galleryOrder: galleryOrder++ }
      : href ? { kind: "link", url: href } : undefined;
    const layout = css.display?.includes("flex") && css["flex-direction"] !== "column" || tag === "tr" || grid && children.length > 1 ? "row"
      : Array.from(el.children).some(c => styles.get(c)?.position === "absolute") ? "overlay"
      : textTags.has(tag) && children.every(n => n.kind === "text") ? "text" : "column";
    if (layout === "column") {
      const block = !css.display || css.display === "block";
      if (block) delete style.gap;
      for (const { node, css } of items) {
        const top = css["margin-top"];
        if (!top) continue;
        const em = top.match(/^(\d*\.?\d+)em$/);
        const margin = em ? Number(em[1]) * (node.style?.fontSize ?? fontSize) : px(top);
        if (margin) node.style = { ...node.style, marginTop: Math.max(margin, node.style?.marginTop ?? 0) };
      }
      const first = children[0]?.style;
      if (block && !style.padding && !style.border && first?.marginTop) {
        style.marginTop = first.marginTop;
        delete first.marginTop;
      }
    }
    if (layout === "overlay" && !style.aspect) style.aspect = children.find(n => n.kind === "image" || n.kind === "video")?.style?.aspect;
    if (layout === "text" && children.length === 1 && children[0]?.text !== undefined && !children[0].style) {
      return { ...props, kind: "text", action: intent, text: children[0].text };
    }
    if (tag === "details") {
      const summary = el.querySelector("summary");
      const text = summary?.textContent.trim() || summary?.querySelector("[aria-label]")?.getAttribute("aria-label") || "Details";
      return { ...props, kind: "disclosure", text, children };
    }
    return { ...props, alt: props.alt || (picture ? picture.getAttribute("alt") || "Open image" : undefined), kind: tag === "button" && layout !== "overlay" ? "button" : layout, action: intent, children };
  }
  const node = convert(root)!;
  if (markup.value.length < 64_000) {
    if (recent.size >= 128 && !recent.has(key)) recent.delete(recent.keys().next().value!);
    recent.set(key, { markup: markup.value, css, media, node });
  }
  return node;
}
