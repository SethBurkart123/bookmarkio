import { defineCapture, onToggle } from "bookmarkio/capture";
import { basename, extname } from "node:path";
import { z } from "zod";
import {
  blocks,
  csvRows,
  definePlugin,
  exportFiles,
  fetchPublic,
  html,
  mediaSrc,
  renderLinkBookmark,
  type Attachment,
  type Block,
  type Bookmark,
  type CommentNode,
  type FactItem,
  type Handoff,
  type Item,
  type LinkMeta,
  type View,
} from "bookmarkio";
import { googleMapsUrl, normalise } from "../sync-server/url";
import { connectedReviews, type readReviewCards } from "./shared/google-maps-reviews";

const maps = "https://www.google.com/maps";
const FIRST_PHOTOS = 6;

export type PlaceReview = {
  id?: string;
  author?: string;
  avatar?: string;
  rating?: number;
  date?: string;
  text?: string;
  photos?: string[];
  reply?: string;
};

export type Place = {
  category?: string;
  address?: string;
  phone?: string;
  reviewCount?: string;
  rating?: number;
  photos?: string[];
  reviews?: PlaceReview[];
};

export type Meta = {
  siteName?: string;
  favicon?: string;
  mapImage?: string;
  placePhoto?: string;
  placeWebsite?: string;
  place?: Place;
};

function coordinates(lat: unknown, lng: unknown) {
  if (typeof lat === "number" && typeof lng === "number" && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
    return [lat, lng] as const;
  }
}

async function placeDetails(query: string) {
  try {
    const res = await fetchPublic(`${maps}?output=embed&hl=en&${query}`, { signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return;
    // The public place embed serializes the information shown beside its map in this payload.
    const payload = (await res.text()).match(/\binitEmbed\((\[.*\])\);/)?.[1];
    const place = payload && JSON.parse(payload)?.[21]?.[3];
    const coord = coordinates(place?.[0]?.[2]?.[0], place?.[0]?.[2]?.[1]);
    if (!coord || typeof place[1] !== "string") return;
    const label = (index: number): string | undefined => (typeof place[index] === "string" ? place[index] : undefined);
    const fields = {
      category: label(12),
      address: label(13),
      phone: label(7),
      reviewCount: label(4),
      rating: typeof place[3] === "number" && place[3] > 0 && place[3] <= 5 ? (place[3] as number) : undefined,
    };
    const score = [fields.rating?.toFixed(1), fields.reviewCount && `(${fields.reviewCount})`].filter(Boolean).join(" ");
    let website = typeof place[11]?.[0] === "string" ? URL.parse(place[11][0], maps) : null;
    if (website?.origin === "https://www.google.com" && website.pathname === "/url") {
      website = URL.parse(website.searchParams.get("q") ?? "");
    }
    const feature = typeof place[0][0] === "string" && /^0x[\da-f]+:0x[\da-f]+$/i.test(place[0][0]) ? (place[0][0] as string) : undefined;
    return {
      title: place[1] as string,
      coord,
      fields,
      feature,
      text: [fields.category, fields.address, score, fields.phone].filter(Boolean).join(" · "),
      website: website && /^https?:$/.test(website.protocol) ? normalise(website) : undefined,
    };
  } catch {}
}

function googlePhoto(value: unknown) {
  const url = typeof value === "string" && URL.parse(value, maps);
  if (url && url.protocol === "https:" && /(?:^|\.)googleusercontent\.com$/.test(url.hostname)) return url.href;
}

function contributionPhoto(value: unknown) {
  return googlePhoto(value)?.replace(/=w\d+-h\d+[^/]*$/, "");
}

function attachPhotos(item: Item<Meta>, photos: string[]) {
  const known = new Set(item.attachments?.map((a) => a.url));
  const added = [...new Set(photos)].filter((url) => !known.has(url));
  item.attachments = [...(item.attachments ?? []), ...added.map((url) => ({ type: "image" as const, url }))];
}

export function attachPlaceReviews(item: Item<Meta>, reviews: ReturnType<typeof readReviewCards>) {
  const place = item.meta?.place;
  const full: PlaceReview[] = reviews.map((review) => ({
    ...review,
    avatar: googlePhoto(review.avatar),
    photos: [...new Set(review.photos.map(contributionPhoto).filter((url): url is string => !!url))],
  }));
  attachPhotos(item, full.flatMap((review) => (review.avatar ? [...(review.photos ?? []), review.avatar] : (review.photos ?? []))));
  item.meta = { ...item.meta, place: { ...(place && typeof place === "object" ? place : {}), reviews: full } };
  return item;
}

async function placeContributions(feature: string) {
  try {
    const url = new URL(`${maps}/preview/place`);
    // Request the photo strip included in the public place panel.
    url.search = new URLSearchParams({ hl: "en", pb: `!1m1!1s${feature}!13m9!15m8!1m7!1m2!1m1!1e2!2m2!1i195!2i195!3i20` }).toString();
    const res = await fetchPublic(url, { signal: AbortSignal.timeout(3_000) });
    if (!res.ok) return;
    const body = await res.text();
    if (!body.startsWith(")]}'\n")) return;
    const place = JSON.parse(body.slice(5))?.[6];
    if (place?.[10] !== feature) return;
    const photos = new Set<string>();
    for (const photo of Array.isArray(place[51]?.[0]) ? place[51][0] : []) {
      const photoUrl = photo?.[20] === "Photo" && contributionPhoto(photo[6]?.[0]);
      if (photoUrl) photos.add(photoUrl);
    }
    const reviews = new Map<string, PlaceReview>();
    for (const review of Array.isArray(place[31]?.[1]) ? place[31][1] : []) {
      const [text, id, stars] = [review?.[1], review?.[10], review?.[9]];
      if (typeof text !== "string" || typeof id !== "string") continue;
      const rating = typeof stars === "number" && stars >= 1 && stars <= 5 ? stars : undefined;
      reviews.set(id, { id, text: text.replace(/^"|"$/g, ""), rating, avatar: googlePhoto(review[6]?.[1]?.[3]) });
    }
    return { photos: [...photos], reviews: [...reviews.values()] };
  } catch {}
}

function centered(image: string | undefined, coord: readonly [number, number]) {
  const url = image && URL.parse(image);
  const center = url && url.searchParams.get("center")?.split(",").map(Number);
  return (
    url &&
    url.protocol === "https:" &&
    url.hostname === "maps.google.com" &&
    url.pathname === "/maps/api/staticmap" &&
    center?.[0] === coord[0] &&
    center[1] === coord[1]
  );
}

async function openGraph(url: string, timeout: number) {
  try {
    const res = await fetchPublic(url, { signal: AbortSignal.timeout(timeout) });
    if (!res.ok) return;
    const tags: { title?: string; image?: string } = {};
    await new HTMLRewriter()
      .on('meta[property="og:image"], meta[property="og:title"]', {
        element(e) {
          const key = e.getAttribute("property") === "og:title" ? "title" : "image";
          tags[key] ??= e.getAttribute("content")?.replaceAll("&amp;", "&");
        },
      })
      .transform(res)
      .text();
    return { title: tags.title, image: tags.image ? URL.parse(tags.image, res.url) : null };
  } catch {}
}

async function placeImage(coord: readonly [number, number], existing?: string) {
  if (centered(existing, coord)) return existing;
  const og = await openGraph(`${maps}/@${coord.join(",")},16z`, 4_000);
  if (centered(og?.image?.href, coord)) return og?.image?.href;
}

async function placePhoto(website: string, title: string) {
  const og = await openGraph(website, 3_000);
  const photo = og?.image;
  // A business homepage may advertise a different location. Use the image only for a page titled for this place.
  const name = og?.title?.toLowerCase().split(/\s+[|–—-]\s+/)[0]?.trim();
  if (name === title.toLowerCase().trim() && photo && /^https?:$/.test(photo.protocol)) return photo.href;
}

const savedPlaces = z.object({
  type: z.literal("FeatureCollection"),
  features: z.array(
    z.object({
      properties: z.object({
        "Google Maps URL": z.string().optional(),
        Title: z.string().optional(),
        Published: z.string().optional(),
        Location: z
          .object({
            "Business Name": z.string().optional(),
            Address: z.string().optional(),
          })
          .optional(),
      }),
    }),
  ),
});

function* placeList(text: string, list: string): Iterable<Handoff> {
  const rows = csvRows(text);
  let header: string[] | undefined;
  for (const row of rows) {
    if (!header) {
      if (row.includes("URL") && row.includes("Title")) header = row;
      continue;
    }
    const columns = header;
    const field = (name: string) => row[columns.indexOf(name)]?.trim();
    const url = field("URL");
    if (!url || !/^https?:\/\//i.test(url)) continue;
    yield {
      handoff: true,
      url,
      title: field("Title"),
      folder: [list],
      note: [field("Note"), field("Comment")].filter(Boolean).join("\n") || undefined,
    };
  }
  if (!header) throw new Error("Expected a Takeout Saved list CSV with Title and URL columns.");
}

async function readPlace(url: URL, page: LinkMeta): Promise<Item<Meta>> {
  const { article, attachments = [] } = page.extractArticle?.() ?? {};
  if (page.image && !attachments.some((a) => a.url === page.image)) {
    attachments.unshift({ type: "image", url: page.image });
  }
  const generic =
    !page.title ||
    [url.hostname, page.siteName].some((host) => host.toLowerCase() === page.title.toLowerCase()) ||
    /^(?:www\.)?[\w.-]+\.com$/i.test(page.title) ||
    /^google maps$/i.test(page.title) ||
    /log in|sign in/i.test(page.title);

  const item: Item<Meta> = {
    externalId: url.href,
    url: url.href,
    title: generic ? "Saved Google Maps location" : page.title,
    text: page.description ?? "",
    author: page.author,
    createdAt: page.publishedAt,
    site: { name: "Google Maps", icon: page.favicon },
    article,
    attachments,
    meta: { siteName: "Google Maps", favicon: page.favicon },
  };

  const resolved = URL.parse(page.url);
  const selected = resolved && googleMapsUrl(resolved) ? resolved : url;
  const slug = selected.pathname.match(/\/(?:maps\/)?place\/([^/]+)/)?.[1];
  const title = slug && new URLSearchParams(`q=${slug.replaceAll("&", "%26")}`).get("q");
  const hex = slug && selected.pathname.match(/!1s0x[\da-f]+:0x([\da-f]+)(?:!|$)/i)?.[1];
  const cid = selected.searchParams.get("cid") ?? (hex && BigInt(`0x${hex}`).toString());
  const pair = selected.pathname.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
  const coord = pair && coordinates(Number(pair[1]), Number(pair[2]));
  if (title && item.title === "Saved Google Maps location") item.title = title;
  if (!page.hasHtml || (!cid && !title)) return item;

  const [details, centeredImage] = await Promise.all([
    placeDetails(cid ? `cid=${encodeURIComponent(cid)}` : `q=${encodeURIComponent(title!)}`),
    coord && placeImage(coord, page.image),
  ]);
  const place = details && (!coord || (details.coord[0] === coord[0] && details.coord[1] === coord[1])) ? details : undefined;
  const website = place?.website;
  if (place) {
    item.title = place.title;
    item.text = place.text;
  }
  if (/^Find local businesses, view maps and get driving directions in Google Maps\.?$/i.test(item.text)) {
    item.text = "";
  }
  const [image, photo, contributions] = await Promise.all([
    coord ? centeredImage : details && placeImage(details.coord, page.image),
    website && item.title && placePhoto(website, item.title),
    place?.feature ? placeContributions(place.feature) : undefined,
  ]);
  if (image) {
    item.attachments = [{ type: "image", url: image }];
  }
  const photos = [...new Set([...(contributions?.photos ?? []), ...(photo ? [photo] : [])])];
  attachPhotos(item, [...photos, ...(contributions?.reviews.flatMap((r) => (r.avatar ? [r.avatar] : [])) ?? [])]);
  item.meta = {
    ...item.meta,
    mapImage: image || undefined,
    placePhoto: photo || undefined,
    placeWebsite: website,
    place: place && { ...place.fields, photos, reviews: contributions?.reviews ?? [] },
  };
  return item;
}

const hasDetailedReviews = (reviews?: PlaceReview[]) =>
  Array.isArray(reviews) && reviews.some((r) => !!(r.author || r.date || r.reply || r.photos?.length));

const words = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

function mapPinBlock(map: Attachment, title: string | undefined, url: string, linkOut: boolean): Block {
  const inner = html`<div class="gmaps-map"><img src="${mediaSrc(map)}" alt="" width="1200" height="628" loading="lazy" /></div>`;
  return {
    kind: "custom",
    html: linkOut
      ? html`<a class="gmaps-map-link" href="${url}" aria-label="Open ${title ?? "location"} in Google Maps">${inner}</a>`
      : inner,
  };
}

function renderPlace(b: Bookmark<Meta>, view: "card" | "detail"): View {
  const m = b.meta;
  if (!m.mapImage && !m.placePhoto && !m.placeWebsite && !m.place) {
    return renderLinkBookmark(b, view);
  }
  const place = m.place ?? {};
  const findImage = (url?: string) => (url ? b.attachments.find((a) => a.type === "image" && a.url === url) : undefined);
  const source = (url: unknown) => {
    const saved = typeof url === "string" ? findImage(url) : undefined;
    return saved ? mediaSrc(saved) : typeof url === "string" && /^https:\/\//i.test(url) ? url : undefined;
  };
  const pictures = (urls: unknown, skip: unknown[] = []) => {
    const hidden = new Set(skip.map(source));
    return [...new Set(Array.isArray(urls) ? urls.map(source) : [])].filter((s): s is string => !!s && !hidden.has(s));
  };

  const photo = findImage(m.placePhoto);
  const map = findImage(m.mapImage);
  const site = b.site ?? { name: m.siteName ?? "Google Maps", icon: m.favicon };

  if (view === "card") {
    return {
      blocks: blocks(
        { kind: "header", site },
        b.title && { kind: "title", text: b.title },
        b.text && { kind: "text", content: b.text, clamp: 3 },
        map
          ? mapPinBlock(map, b.title, b.url, false)
          : photo && {
              kind: "media",
              items: [{ type: "image", src: mediaSrc(photo), width: 1200, height: 628, aspect: 1.91 }],
            },
      ),
    };
  }

  const website = typeof m.placeWebsite === "string" ? URL.parse(m.placeWebsite) : null;
  const directions = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent([b.title, place.address].filter(Boolean).join(", "))}`;
  const tel = place.phone ? `tel:${place.phone.replace(/[^\d+]/g, "")}` : undefined;
  const reviewCount = place.reviewCount ?? (typeof place.reviews === "string" ? place.reviews : undefined);

  const facts: FactItem[] = [
    ...(typeof place.rating === "number"
      ? [{ icon: "star" as const, label: place.rating.toFixed(1), value: reviewCount, rating: place.rating }]
      : []),
    ...(place.address ? [{ icon: "pin" as const, label: place.address, copy: place.address }] : []),
    ...(website && /^https?:$/.test(website.protocol)
      ? [{ icon: "globe" as const, label: website.hostname.replace(/^www\./, ""), url: website.href }]
      : []),
    ...(place.phone ? [{ icon: "phone" as const, label: place.phone, url: tel, copy: place.phone }] : []),
  ];

  const photos = pictures(place.photos, [m.mapImage, m.placePhoto]);
  const reviews = (Array.isArray(place.reviews) ? place.reviews : [])
    .filter((r) => r && typeof r === "object")
    .map((r) => ({
      id: r.id,
      name: words(r.author),
      avatar: source(r.avatar),
      date: words(r.date),
      text: words(r.text),
      reply: words(r.reply),
      photos: pictures(r.photos),
      rating: typeof r.rating === "number" && r.rating > 0 && r.rating <= 5 ? Math.round(r.rating) : undefined,
    }))
    .filter((r) => r.text || r.photos.length || r.rating);

  const reviewNodes: CommentNode[] = reviews.map((r) => ({
    id: r.id,
    author: r.name ?? "Reviewer",
    avatar: r.avatar,
    time: r.date,
    score: r.rating ? `${"★".repeat(r.rating)}${"☆".repeat(5 - r.rating)}` : undefined,
    text: r.text,
    blocks: r.photos.length > 0
      ? [{ kind: "media", layout: "gallery", items: r.photos.map((src) => ({ type: "image", src, url: src })) }]
      : undefined,
    replies: r.reply ? [{ author: "Response from the owner", text: r.reply }] : undefined,
  }));

  return {
    blocks: blocks(
      photo
        ? {
            kind: "media",
            layout: "hero",
            heroTitle: b.title,
            items: [{ type: "image", src: mediaSrc(photo), width: 1200, height: 628 }],
          }
        : map && mapPinBlock(map, b.title, b.url, true),
      !photo && b.title && { kind: "title", text: b.title },
      place.category && { kind: "text", content: place.category, tone: "muted" },
      !m.place && b.text && { kind: "text", content: b.text },
      {
        kind: "actions",
        items: [
          { action: "link", icon: "navigate", label: "Directions", url: directions, primary: true },
          { action: "link", icon: "external-link", label: "Open in Maps", url: b.url },
        ],
      },
      facts.length > 0 && { kind: "facts", items: facts },
      photo && map && mapPinBlock(map, b.title, b.url, true),
      photos.length > 0 && {
        kind: "media",
        layout: "gallery",
        items: photos.slice(0, FIRST_PHOTOS).map((src) => ({ type: "image", src, url: src })),
      },
      photos.length > FIRST_PHOTOS && {
        kind: "disclosure",
        summary: `Show ${photos.length - FIRST_PHOTOS} more photo${photos.length - FIRST_PHOTOS === 1 ? "" : "s"}`,
        blocks: [
          {
            kind: "media",
            layout: "gallery",
            items: photos.slice(FIRST_PHOTOS).map((src) => ({ type: "image", src, url: src })),
          },
        ],
      },
      reviewNodes.length > 0 && { kind: "comments", title: "Reviews", items: reviewNodes },
    ),
  };
}

export const capture = defineCapture({
  matches: ["https://www.google.com/maps/*", "https://maps.google.com/*", "https://www.google.com.au/maps/*"],
  feeds: [{ id: "lists", name: "Saved places", lists: true }],
  responses: [],
  setup(cap) {
    // Only a list picker opened from this place’s Save control can file a place.
    let saving: string | undefined;
    document.addEventListener("click", event => {
      if (event.isTrusted && event.composedPath().some(n => n instanceof Element && n.matches('[data-value="Save"], [data-value="Saved"], button[jsaction*="save" i], button[aria-label^="Save"]')))
        saving = location.pathname;
    }, { capture: true, passive: true });
    const options = '[role="menuitemcheckbox"], [role="checkbox"], [role="option"][aria-selected]';
    function place(el: Element) {
      if (saving !== location.pathname || !location.pathname.includes("/place/") || !el.closest('[role="menu"], [role="listbox"], [role="dialog"]')) return;
      const title = document.querySelector("h1")?.textContent?.trim();
      const name = (el.getAttribute("aria-label") || (el as HTMLElement).innerText)?.trim().split("\n")[0];
      const attr = el.hasAttribute("aria-checked") ? "aria-checked" : "aria-selected";
      const before = el.getAttribute(attr);
      if (!title || !name || !before) return;
      const url = new URL(location.href);
      url.search = url.hash = "";
      const id = url.href;
      const address = document.querySelector('[data-item-id="address"]')?.textContent?.trim();
      return { before, attr, feed: "lists/" + name, item: { externalId: id, url: id, title, text: address || title, partial: true as const, meta: { place: { address } } } };
    }
    cap.observe(options, el => {
      const entry = place(el);
      if (entry?.before === "true") cap.save(entry.feed, entry.item);
    });
    onToggle(options, el => {
      const entry = place(el);
      if (!entry) return;
      return () => {
        const after = el.getAttribute(entry.attr);
        if (after === entry.before || !after) return false;
        if (after === "true") cap.save(entry.feed, entry.item, true);
        else cap.unsave(entry.feed, entry.item.externalId);
        return true;
      };
    });
  },
});

export default definePlugin<Meta>({
  id: "googlemaps",
  name: "Google Maps",
  site: "https://maps.google.com",
  loginUrl: maps,
  refresh: "auto",
  match(url) {
    return googleMapsUrl(url) ? { externalId: url.href, url: url.href } : undefined;
  },
  async read(url, ctx) {
    if (!googleMapsUrl(url)) return;
    const page = await ctx.page();
    return readPlace(url, page);
  },
  async fetch({ page }, url): Promise<Item<Meta> | undefined> {
    if (!googleMapsUrl(url)) return;
    await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 10_000 });
    const resolved = new URL(page.url());
    if (!googleMapsUrl(resolved)) return;
    const [item, reviews] = await Promise.all([
      readPlace(url, {
        url: resolved.href,
        title: "Google Maps",
        siteName: "Google Maps",
        hasHtml: true,
        favicon: "https://www.google.com/images/branding/product/ico/web_maps_icon_32dp.ico",
      }),
      connectedReviews(page),
    ]);
    return reviews.length ? attachPlaceReviews(item, reviews) : item;
  },
  merge(stored, fresh) {
    const storedReviews = stored.meta.place?.reviews;
    const freshReviews = fresh.meta?.place?.reviews;
    if (!hasDetailedReviews(storedReviews) || hasDetailedReviews(freshReviews)) return;
    const reviewUrls = new Set(
      storedReviews!.flatMap((r) => [...(r.photos ?? []), ...(r.avatar ? [r.avatar] : [])]),
    );
    const freshAttachments = fresh.attachments ?? [];
    const knownUrls = new Set(freshAttachments.map((a) => a.url));
    const keptAttachments = stored.attachments.filter((a) => reviewUrls.has(a.url) && !knownUrls.has(a.url));
    return {
      attachments: [...freshAttachments, ...keptAttachments],
      meta: {
        ...fresh.meta,
        place: {
          ...stored.meta.place,
          ...fresh.meta?.place,
          reviews: storedReviews,
        },
      },
    };
  },
  async *importFile(name, file) {
    const zip = /\.zip$/i.test(name);
    for await (const member of exportFiles(file, (path) =>
      zip
        ? /(?:^|\/)(?:Saved\/[^/]+\.csv|Maps \(your places\)\/Saved Places\.json)$/i.test(path)
        : /\.(?:csv|json|geojson)$/i.test(path),
    )) {
      const text = (await member.text()).replace(/^\uFEFF/, "");
      if (/\.csv$/i.test(member.name)) {
        yield* placeList(text, basename(member.name, extname(member.name)));
      } else {
        const data = savedPlaces.parse(JSON.parse(text));
        for (const { properties: p } of data.features) {
          const url = p["Google Maps URL"];
          if (!url || !/^https?:\/\//i.test(url)) continue;
          yield {
            handoff: true,
            url,
            title: p.Title || p.Location?.["Business Name"],
            note: p.Location?.Address,
            savedAt: p.Published,
            folder: ["Starred places"],
          };
        }
      }
    }
  },
  css: `
.gmaps-map-link { display: block; }
.gmaps-map { position: relative; aspect-ratio: 1.91 / 1; overflow: hidden; border-radius: 12px; background: var(--muted); }
.plugin-body .gmaps-map img { height: 100%; }
.gmaps-map::after {
  content: "";
  position: absolute;
  top: 50%;
  left: 50%;
  width: 18px;
  height: 18px;
  border: 2px solid white;
  border-radius: 50% 50% 50% 0;
  background: #c5221f;
  box-shadow: 0 2px 5px #0005;
  transform-origin: bottom left;
  transform: translateY(-100%) rotate(-45deg);
  pointer-events: none;
}
`,
  render: renderPlace,
});
