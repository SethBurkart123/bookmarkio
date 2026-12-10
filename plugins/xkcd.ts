import { z } from "zod";
import { blocks, definePlugin, mediaSrc } from "bookmarkio";

export type Meta = { num: number; alt: string; date?: string };

const comic = z.object({
  num: z.number(),
  title: z.string(),
  img: z.string().url(),
  alt: z.string(),
  year: z.string(),
  month: z.string(),
  day: z.string(),
  transcript: z.string().optional(),
});

const parseNum = (url: URL) =>
  /^(?:m\.)?xkcd\.com$/.test(url.hostname) ? url.pathname.match(/^\/(\d+)\/?$/)?.[1] : undefined;

export default definePlugin<Meta>({
  id: "xkcd",
  name: "xkcd",
  site: "https://xkcd.com",
  match(url) {
    const num = parseNum(url);
    return num ? { externalId: num, url: `https://xkcd.com/${num}/` } : undefined;
  },
  async read(url, ctx) {
    const num = parseNum(url);
    if (!num) return;
    const canonical = `https://xkcd.com/${num}/`;
    try {
      const c = await ctx.json(`${canonical}info.0.json`, comic);
      const date = `${c.year}-${c.month.padStart(2, "0")}-${c.day.padStart(2, "0")}`;
      return {
        externalId: String(c.num),
        url: canonical,
        title: c.title,
        site: { name: "xkcd" },
        createdAt: date,
        text: [c.alt, c.transcript].filter(Boolean).join("\n\n"),
        attachments: [{ type: "image", url: c.img, alt: c.alt }],
        meta: { num: c.num, alt: c.alt, date },
      };
    } catch {
      const page = await ctx.page();
      return ctx.fallback<Meta>({
        externalId: num,
        url: canonical,
        site: { name: "xkcd" },
        meta: { num: Number(num), alt: page.description ?? "" },
      });
    }
  },
  render(b, view) {
    const m = b.meta;
    const picture = b.attachments.find((a) => a.type === "image");
    return {
      blocks: blocks(
        { kind: "title", text: b.title ?? b.externalId, suffix: `#${m.num}` },
        picture && {
          kind: "media",
          items: [{
            type: "image",
            src: mediaSrc(picture),
            alt: picture.alt ?? m.alt,
            fit: "contain",
            paper: true,
            url: mediaSrc(picture),
          }],
        },
        view === "detail" && m.alt && { kind: "text", content: m.alt, tone: "muted", italic: true },
        m.date && { kind: "metrics", items: [{ icon: "calendar", time: m.date }] },
      ),
    };
  },
});
