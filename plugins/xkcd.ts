import { z } from "zod";
import type { PluginNode } from "../src/plugin-ui";
import { mediaSrc, type Item, type LinkMeta, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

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

async function fromUrl(url: URL, page: LinkMeta): Promise<Item | undefined> {
  const num = /^(?:m\.)?xkcd\.com$/.test(url.hostname) ? url.pathname.match(/^\/(\d+)\/?$/)?.[1] : undefined;
  if (!num) return;
  const canonical = `https://xkcd.com/${num}/`;
  try {
    const r = await fetchPublic(`${canonical}info.0.json`, { headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`xkcd returned HTTP ${r.status}`);
    const c = comic.parse(await r.json());
    const date = `${c.year}-${c.month.padStart(2, "0")}-${c.day.padStart(2, "0")}`;
    return {
      externalId: String(c.num), url: canonical, title: c.title, createdAt: date,
      text: [c.alt, c.transcript].filter(Boolean).join("\n\n"),
      attachments: [{ type: "image", url: c.img }],
      meta: { num: c.num, alt: c.alt, date } satisfies Meta,
    };
  } catch {
    return {
      externalId: num, url: canonical, title: page.title, text: page.description ?? "",
      attachments: page.image ? [{ type: "image", url: page.image }] : [],
      meta: { num: Number(num), alt: page.description ?? "" } satisfies Meta,
    };
  }
}

export default {
  id: "xkcd",
  name: "xkcd",
  site: "https://xkcd.com",
  fromUrl,
  render(b, view) {
    const m = b.meta as Meta;
    const picture = b.attachments.find(a => a.type === "image");
    const children: PluginNode[] = [{
      kind: "row", style: { gap: 8 }, children: [
        { kind: "text", text: "#" + m.num, style: { weight: 500, tone: "muted" } },
        { kind: "text", text: b.title, style: { weight: 600 } },
      ],
    }];
    if (picture) children.push({ kind: "image", src: mediaSrc(picture), alt: m.alt, style: { fit: "contain", radius: 8, padding: 8, background: "paper", maxHeight: view === "card" ? 320 : undefined }, action: { kind: "image", url: mediaSrc(picture) } });
    if (view === "detail" && m.alt) children.push({ kind: "text", text: m.alt, style: { tone: "muted", italic: true } });
    if (m.date) children.push({ kind: "text", text: m.date, style: { fontSize: 14, tone: "muted" } });
    return { kind: "column", style: { gap: 8 }, children };
  },
} satisfies Plugin;
