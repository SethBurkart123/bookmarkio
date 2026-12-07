import { z } from "zod";
import { html, mediaSrc, type Item, type LinkMeta, type Plugin } from "../src/contracts";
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
  css: `
.plugin-body .xkcd > * + * { margin-top: 8px; }
.plugin-body .xkcd-title { display: flex; gap: 8px; align-items: baseline; font-size: 15px; font-weight: 600; }
.xkcd-title > span { color: var(--muted-foreground); font-variant-numeric: tabular-nums; font-weight: 500; }
.plugin-body .xkcd img { display: block; max-width: 100%; height: auto; background: #fff; padding: 8px; border-radius: 8px; }
.plugin-body[data-view="card"] .xkcd img { max-height: 320px; object-fit: contain; }
.xkcd-alt { color: var(--muted-foreground); font-style: italic; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const picture = b.attachments.find((a) => a.type === "image");
    return html`<article class="xkcd">
      <h3 class="xkcd-title"><span>#${m.num}</span>${b.title}</h3>
      ${picture && html`<img src="${mediaSrc(picture)}" alt="${m.alt}" loading="lazy" />`}
      ${view === "detail" && m.alt && html`<p class="xkcd-alt">${m.alt}</p>`}
      ${m.date && html`<time class="meta" datetime="${m.date}">${m.date}</time>`}
    </article>`;
  },
} satisfies Plugin;
