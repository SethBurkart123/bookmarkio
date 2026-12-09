import type { Plugin } from "../../src/contracts";
import web from "../web";

/** Keep the pasted permalink, including private note IDs in fragments, when a login page supplies the metadata. */
export function platformLink(name: string, fallback: (url: URL) => string | undefined): Pick<Plugin, "fromUrl" | "css" | "render"> {
  return {
    fromUrl(url, page) {
      const title = fallback(url);
      if (!title) return;
      const item = web.fromUrl(url, page);
      if (!page.video && title.endsWith(" reel") && !item.attachments.some(a => a.type === "video")) item.attachments.push({ type: "video", url: url.href });
      const generic = !page.title || [url.hostname, page.siteName].some(host => host.toLowerCase() === page.title.toLowerCase()) || /^(?:www\.)?[\w.-]+\.com$/i.test(page.title) ||
        /^(facebook|instagram|google maps|google keep|raindrop\.io|pocket)$/i.test(page.title) ||
        /log in|sign in|login • instagram/i.test(page.title);
      return { ...item, externalId: url.href, url: url.href, title: generic ? title : page.title, meta: { ...item.meta, siteName: name } };
    },
    css: web.css, render: web.render,
  };
}
