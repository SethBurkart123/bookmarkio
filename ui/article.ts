import { Marked } from "marked";
import { mediaSrc, type Attachment } from "../src/contracts.ts";

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const web = (url: string, ...more: string[]) => {
  const u = URL.parse(url);
  return u && ["http:", "https:", ...more].includes(u.protocol) ? u.href : undefined;
};

/** The archived Markdown as HTML: raw HTML dropped, only web and mail links, each image from its saved copy when there is one. */
export function articleHtml(markdown: string, attachments: Attachment[]) {
  const saved = new Map(attachments.map((a) => [a.url, mediaSrc(a)]));
  return new Marked({
    renderer: {
      html: () => "",
      link({ href, tokens }) {
        const inner = this.parser.parseInline(tokens);
        const url = web(href, "mailto:");
        return url ? `<a href="${escape(url)}" target="_blank" rel="noreferrer">${inner}</a>` : inner;
      },
      image({ href, text }) {
        const url = web(href);
        return url ? `<img src="${escape(saved.get(href) ?? saved.get(url) ?? url)}" alt="${escape(text)}" loading="lazy">` : "";
      },
    },
  }).parse(markdown, { async: false });
}
