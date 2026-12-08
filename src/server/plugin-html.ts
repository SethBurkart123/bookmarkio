import { Html, html } from "../contracts";
import type { PluginNode } from "../plugin-ui";

/** Render the same native composition into browser controls that the existing post host handles. */
export function webView(node: PluginNode): Html {
  const styled = node.style || ["row", "column", "overlay"].includes(node.kind);
  const attrs = html`${node.className && html` class="${node.className}"`}${styled && html` data-plugin-style="${JSON.stringify([node.kind, node.style ?? {}])}"`}${node.alt && html` aria-label="${node.alt}"`}`;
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
