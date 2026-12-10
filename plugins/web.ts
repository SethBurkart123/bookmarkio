import { definePlugin, importBookmarkFile, renderLinkBookmark, type Item } from "bookmarkio";

export type Meta = {
  siteName: string;
  favicon?: string;
  screenshotPending?: boolean;
  authorAvatar?: string;
  authorHandle?: string;
  authorVerified?: boolean;
};

/** Any pasted link, as its page's own preview: site, title, description and image. Nothing to sign in to or sync. */
export default definePlugin<Meta>({
  id: "web",
  name: "Links",
  importFile: importBookmarkFile,
  async read(_url, ctx) {
    const page = await ctx.page();
    const { article, attachments = [] } = page.extractArticle?.() ?? {};
    if (page.isPdf) attachments.push({ type: "other", url: page.url });
    if (page.image && !attachments.some((a) => a.url === page.image)) {
      attachments.unshift({ type: "image", url: page.image });
    }
    return {
      externalId: page.url,
      url: page.url,
      title: page.title,
      text: page.description ?? "",
      author: page.author,
      creator: page.author ? { name: page.author } : undefined,
      site: { name: page.siteName, icon: page.favicon },
      createdAt: page.publishedAt,
      article,
      attachments,
      meta: {
        siteName: page.siteName,
        favicon: page.favicon,
        screenshotPending: page.hasHtml && !attachments.length ? true : undefined,
      },
    };
  },
  async enrich(b, ctx) {
    if (b.meta.screenshotPending && !b.attachments.some((a) => a.type === "image")) {
      return (await ctx.screenshot()) as Partial<Item<Meta>> | undefined;
    }
  },
  render: renderLinkBookmark,
});
