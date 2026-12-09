import { html, mediaSrc, type Item, type LinkMeta, type Plugin } from "../src/contracts";
import { fetchPublic } from "../src/outbound";

export type Meta = { description: string; subjects: string[]; year?: string };

const get = (href: string): Promise<any> =>
  fetchPublic(href, { headers: { "User-Agent": "bookmarkest" }, signal: AbortSignal.timeout(8000) })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Open Library returned HTTP ${r.status}`))));

const text = (v: unknown) => (typeof v === "string" ? v : typeof (v as { value?: unknown })?.value === "string" ? (v as { value: string }).value : "");

async function fromUrl(url: URL, page: LinkMeta): Promise<Item | undefined> {
  if (url.hostname !== "openlibrary.org" && url.hostname !== "www.openlibrary.org") return;
  const m = url.pathname.match(/^\/(works|books)\/(OL\d+[WM])(?:\/|$)/);
  if (!m || (m[1] === "works") !== m[2]!.endsWith("W")) return;
  const path = `/${m[1]}/${m[2]}`;
  try {
    const w = await get(`https://openlibrary.org${path}.json`);
    const authorKey: string | undefined = w.authors?.[0]?.author?.key ?? w.authors?.[0]?.key;
    const author = authorKey && (await get(`https://openlibrary.org${authorKey}.json`).then((a) => a.name as string, () => undefined));
    const description = text(w.description);
    const covers = new Set((w.covers as number[] | undefined)?.filter((c) => c > 0));
    const year = (w.first_publish_date ?? w.publish_date)?.match(/\d{4}/)?.[0];
    return {
      externalId: m[2]!, url: `https://openlibrary.org${path}`, title: w.title, author: author || undefined,
      text: [w.title, author, description].filter(Boolean).join("\n\n"),
      attachments: [...covers].map((cover) => ({ type: "image", url: `https://covers.openlibrary.org/b/id/${cover}-M.jpg` })),
      meta: { description, subjects: w.subjects ?? [], year } satisfies Meta,
    };
  } catch {
    return {
      externalId: m[2]!, url: `https://openlibrary.org${path}`, title: page.title, text: page.description ?? "",
      attachments: page.image ? [{ type: "image", url: page.image }] : [],
      meta: { description: page.description ?? "", subjects: [] } satisfies Meta,
    };
  }
}

export default {
  id: "openlibrary",
  name: "Open Library",
  site: "https://openlibrary.org",
  fromUrl,
  css: `
.plugin-body .openlibrary-book { display: flex; gap: 16px; align-items: flex-start; }
.openlibrary-book > div { flex: 1; min-width: 0; }
.openlibrary-book > div > * + * { margin-top: 4px; }
.plugin-body .openlibrary-book img { width: 72px; aspect-ratio: 2 / 3; height: auto; flex: none; object-fit: cover; border-radius: 4px; background: var(--muted); }
.plugin-body[data-view="detail"] .openlibrary-book img { width: 160px; }
.plugin-body .openlibrary-title { font-size: 15px; font-weight: 600; }
.plugin-body[data-view="detail"] .openlibrary-title { font-size: 22px; }
.plugin-body[data-view="card"] .openlibrary-desc { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.openlibrary-desc { white-space: pre-line; max-width: 68ch; line-height: 1.6; }
.openlibrary-subjects { display: flex; flex-wrap: wrap; gap: 4px; }
.plugin-body[data-view="card"] .openlibrary-subjects { max-height: 20px; overflow: hidden; }
.openlibrary-subjects span { padding: 0 6px; border: 1px solid var(--border); border-radius: 6px; color: var(--muted-foreground); font-size: 11px; line-height: 18px; }
`,
  render(b, view) {
    const m = b.meta as Meta;
    const subjects = view === "card" ? m.subjects.slice(0, 12) : m.subjects;
    const [cover, ...moreCovers] = b.attachments.filter((a) => a.type === "image");
    return html`<article class="openlibrary-book">
      ${cover && html`<img src="${mediaSrc(cover)}" alt="" width="72" height="108" loading="lazy" />`}
      <div>
        <h3 class="openlibrary-title" dir="auto">${b.title}</h3>
        ${(b.author || m.year) && html`<p class="meta">${[b.author, m.year].filter(Boolean).join(", ")}</p>`}
        ${m.description && html`<p class="openlibrary-desc" dir="auto">${m.description}</p>`}
        ${subjects.length > 0 && html`<div class="openlibrary-subjects">${subjects.map((s) => html`<span>${s}</span>`)}</div>`}
        ${view === "detail" && moreCovers.length > 0 && html`<div class="media">${moreCovers.map((a) => html`<img src="${mediaSrc(a)}" alt="" width="160" height="240" loading="lazy" />`)}</div>`}
      </div>
    </article>`;
  },
} satisfies Plugin;
