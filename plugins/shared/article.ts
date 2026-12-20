import { parseHTML } from "linkedom";
import { html, Html, mediaSrc, type Attachment } from "../../src/contracts";

const tags = new Set("a abbr aside b blockquote br caption code dd del details div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img li mark ol p pre s small source span strong sub summary sup table tbody td th thead tr u ul video math mrow mi mn mo mtext msup msub msubsup mfrac msqrt mroot mover munder munderover mtable mtr mtd mspace mstyle".split(" "));
const voidTags = new Set(["br", "hr", "img", "source"]);
const block = /^(p|h[1-6]|li|blockquote|pre|figcaption|tr)$/;
const omit = new Set(["annotation", "noscript", "script", "style", "svg", "template"]);

function web(value: string | null, base?: string, mail = false) {
  const url = value && URL.parse(value, base);
  return url && !url.username && !url.password &&
    (url.protocol === "https:" || url.protocol === "http:" || (mail && url.protocol === "mailto:")) ? url.href : undefined;
}

function clean(document: ParentNode, base?: string, imageBase = base, saved: Attachment[] = [], skip?: string) {
  const attachments = new Map<string, Attachment>();
  const local = new Map(saved.map(a => [a.url, mediaSrc(a)]));
  const src = (value: string | null, type: Attachment["type"]) => {
    const url = web(value, imageBase);
    if (!url) return;
    attachments.set(url, { type, url });
    return local.get(url) ?? url;
  };

  function node(n: Node): Html | string | undefined {
    if (n.nodeType === 3) return n.nodeValue ?? "";
    if (n.nodeType !== 1) return;
    const e = n as Element;
    const tag = e.localName.toLowerCase();
    if (tag === "p" && !e.children.length && !e.textContent?.trim()) return;
    if (omit.has(tag) || (skip && e.matches(skip))) return;
    const kids = () => Array.from(e.childNodes, node);
    if (tag === "iframe") {
      const href = web(e.getAttribute("src"), base);
      if (href && /^https:\/\/(?:(?:www\.)?youtube(?:-nocookie)?\.com\/embed\/|player\.vimeo\.com\/video\/)/i.test(href)) {
        attachments.set(href, { type: "video", url: href });
        return html`<a href="${href}" target="_blank" rel="noreferrer">${e.getAttribute("title") || "Watch video"}</a>`;
      }
      return;
    }
    if (tag === "a") {
      const href = web(e.getAttribute("href"), base, true);
      return href ? html`<a href="${href}" target="_blank" rel="noreferrer">${kids()}</a>` : html`${kids()}`;
    }
    if (tag === "img") {
      const url = src(e.getAttribute("src") || e.getAttribute("data-src"), "image");
      return url ? html`<img src="${url}" alt="${e.getAttribute("alt")}" loading="lazy">` : undefined;
    }
    if (tag === "video") {
      const url = src(e.getAttribute("src"), "video");
      const poster = src(e.getAttribute("poster"), "image");
      const sources = kids();
      const loop = e.hasAttribute("loop") && html` loop muted playsinline`;
      return (url || sources.some(s => s instanceof Html)) ? html`<video${url && html` src="${url}"`}${poster && html` poster="${poster}"`}${loop} controls preload="metadata">${sources}</video>` : undefined;
    }
    if (tag === "source") {
      const url = e.parentElement?.localName === "video" && src(e.getAttribute("src"), "video");
      return url ? html`<source src="${url}">` : undefined;
    }
    if (!tags.has(tag)) return html`${kids()}`;
    const start = tag === "ol" && e.getAttribute("start");
    const open = start && /^\d+$/.test(start) ? `<ol start="${start}">` : `<${tag}>`;
    return voidTags.has(tag) ? new Html(open) : html`${new Html(open)}${kids()}${new Html(`</${tag}>`)}`;
  }

  return { content: String(html`${Array.from(document.childNodes, node)}`).trim(), attachments: [...attachments.values()] };
}

export function articleContent(source: string, base: string, options: { html?: boolean; imageBase?: string; selector?: string; skip?: string } = {}) {
  if (!source.trim()) return {};
  const { document } = parseHTML(options.html ? source : Bun.markdown.html(source));
  const body = options.selector ? document.querySelector(options.selector) : document;
  if (!body) return {};
  const { content, attachments } = clean(body, base, options.imageBase, [], options.skip);
  return { content: content || undefined, attachments };
}

export function renderArticle(content: string, attachments: Attachment[]) {
  const { document } = parseHTML(content);
  return html`<div class="reader-body" dir="auto">${new Html(clean(document, undefined, undefined, attachments).content)}</div>`;
}

export function articleText(content?: string, selector?: string) {
  if (!content) return "";
  function text(node: Node): string {
    if (node.nodeType === 3) return node.nodeValue ?? "";
    const body = Array.from(node.childNodes, text).join("");
    if (node.nodeType !== 1 || !block.test((node as Element).localName)) return body;
    const tag = (node as Element).localName;
    return `${tag === "p" ? body.replace(/\s+/g, " ").trim() : body.trim()}\n\n`;
  }
  const { document } = parseHTML(content);
  const body = selector ? document.querySelector(selector) : document;
  return body ? text(body).trim() : "";
}
