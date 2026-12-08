import { Html, html } from "../contracts";
import type { PluginNode } from "../plugin-ui";

/** Render the same native composition into browser controls that the existing post host handles. */
export function webView(node: PluginNode): Html {
  const s = node.style ?? {};
  const layout = node.kind === "row" || node.kind === "column";
  const tone = { default: "foreground", muted: "muted-foreground", accent: "brand", positive: "tag-green", negative: "tag-red" };
  const styles: Record<string, string | number | undefined> = {
    "margin-left": s.pushEnd ? "auto" : undefined, "padding-inline": s.paddingX,
    "align-self": s.anchor === "center" ? "center" : s.anchor ? "end" : undefined,
    "justify-self": s.anchor === "center" ? "center" : s.anchor === "bottom-left" ? "start" : s.anchor === "bottom-right" ? "end" : undefined,
    display: layout ? "flex" : node.kind === "overlay" ? "grid" : undefined,
    "flex-direction": layout ? node.kind : undefined, gap: s.gap, padding: s.padding, width: s.width, height: s.height,
    "max-height": s.maxHeight, "font-style": s.italic ? "italic" : undefined, "max-width": s.maxWidth, "border-radius": s.radius, "font-size": s.fontSize, "line-height": s.lineHeight?.toString(), "font-weight": s.weight?.toString(),
    "align-items": s.align, "justify-content": s.justify === "between" ? "space-between" : s.justify,
    "flex-wrap": s.wrap ? "wrap" : undefined, "flex-grow": s.grow ? "1" : undefined, "object-fit": s.fit,
    border: s.border ? "1px solid var(--border)" : undefined, color: s.tone && 'var(--' + tone[s.tone] + ')',
    background: s.background === "paper" ? "white" : s.background === "scrim" ? "rgb(0 0 0 / .65)" : s.background && 'var(--' + s.background + ')', "aspect-ratio": s.aspect?.toString(),
  };
  if (s.lines) Object.assign(styles, {display: "-webkit-box", "-webkit-line-clamp": String(s.lines), "-webkit-box-orient": "vertical", overflow: "hidden"});
  const style = Object.entries(styles).filter(([, v]) => v !== undefined).map(([k,v]) => k + ":" + v + (typeof v === "number" ? "px" : "")).join(";");
  const attrs = html`${node.className && html` class="${node.className}"`}${style && html` style="${style}"`}${node.alt && html` aria-label="${node.alt}"`}`;
  const children = node.children?.map(webView);
  const content = html`${node.kind !== "disclosure" && node.text}${children}`;
  let body: Html;
  switch (node.kind) {
    case "image": body = html`<img${attrs} src="${node.src}" alt="${node.alt}" loading="lazy">`; break;
    case "svg": body = html`<span${attrs}>${new Html(node.svg ?? "")}</span>`; break;
    case "video": body = html`<video${attrs} src="${node.src}" poster="${node.poster}" controls preload="metadata"></video>`; break;
    case "pdf": body = html`<iframe${attrs} src="${node.src}" title="${node.alt ?? "PDF"}"></iframe>`; break;
    case "audio": body = html`<audio${attrs} src="${node.src}" controls preload="none"></audio>`; break;
    case "disclosure": body = html`<details${attrs}><summary>${node.text}</summary>${children}</details>`; break;
    case "text": body = node.role === "heading" ? html`<h3${attrs}>${content}</h3>` : node.role === "time" ? html`<time${attrs}>${content}</time>` : html`<span${attrs}>${content}</span>`; break;
    default: body = html`<div${attrs}${node.kind === "overlay" && html` data-plugin-overlay`}>${content}</div>`;
  }
  const a = node.action;
  if (a?.kind === "link") return html`<a href="${a.url}">${body}</a>`;
  if (a?.kind === "play" && a.index !== undefined) return html`<button type="button" data-play="${a.index}">${body}</button>`;
  if (a?.kind === "refresh" || a?.kind === "replies") return html`<button type="button" data-action="${a.kind}">${body}</button>`;
  return body;
}
