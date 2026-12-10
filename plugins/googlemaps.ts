import { platformLink } from "./shared/platform-link";
import { basename, extname } from "node:path";
import { z } from "zod";
import type { Handoff, Item, Plugin } from "../src/contracts";
import { csvRows } from "./shared/csv";
import { exportFiles } from "./shared/export-files";
import { fetchPublic } from "../src/outbound";
import { googleMapsUrl, normalise } from "../sync-server/url";
import { connectedReviews, type readReviewCards } from "./shared/google-maps-reviews";

const link = platformLink("Google Maps", url => googleMapsUrl(url) ? "Saved Google Maps location" : undefined);
const maps = "https://www.google.com/maps";

function coordinates(lat: unknown, lng: unknown) {
  if (typeof lat === "number" && typeof lng === "number" && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return [lat, lng] as const;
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
    const label = (index: number): string | undefined => typeof place[index] === "string" ? place[index] : undefined;
    const fields = { category: label(12), address: label(13), phone: label(7), reviewCount: label(4),
      rating: typeof place[3] === "number" && place[3] > 0 && place[3] <= 5 ? place[3] as number : undefined };
    const score = [fields.rating?.toFixed(1), fields.reviewCount && `(${fields.reviewCount})`].filter(Boolean).join(" ");
    let website = typeof place[11]?.[0] === "string" ? URL.parse(place[11][0], maps) : null;
    if (website?.origin === "https://www.google.com" && website.pathname === "/url") {
      website = URL.parse(website.searchParams.get("q") ?? "");
    }
    const feature = typeof place[0][0] === "string" && /^0x[\da-f]+:0x[\da-f]+$/i.test(place[0][0]) ? place[0][0] as string : undefined;
    return { title: place[1] as string, coord, fields, feature, text: [fields.category, fields.address, score, fields.phone].filter(Boolean).join(" · "),
      website: website && /^https?:$/.test(website.protocol) ? normalise(website) : undefined };
  } catch {}
}

function googlePhoto(value: unknown) {
  const url = typeof value === "string" && URL.parse(value, maps);
  if (url && url.protocol === "https:" && /(?:^|\.)googleusercontent\.com$/.test(url.hostname)) return url.href;
}

function contributionPhoto(value: unknown) {
  return googlePhoto(value)?.replace(/=w\d+-h\d+[^/]*$/, "");
}

function attachPhotos(item: Item, photos: string[]) {
  const known = new Set(item.attachments?.map(a => a.url));
  const added = [...new Set(photos)].filter(url => !known.has(url));
  item.attachments = [...item.attachments ?? [], ...added.map(url => ({ type: "image" as const, url }))];
}

export function attachPlaceReviews(item: Item, reviews: ReturnType<typeof readReviewCards>) {
  const place = item.meta?.place;
  const full = reviews.map(review => ({
    ...review,
    avatar: googlePhoto(review.avatar),
    photos: [...new Set(review.photos.map(contributionPhoto).filter((url): url is string => !!url))],
  }));
  attachPhotos(item, full.flatMap(review => review.avatar ? [...review.photos, review.avatar] : review.photos));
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
      const url = photo?.[20] === "Photo" && contributionPhoto(photo[6]?.[0]);
      if (url) photos.add(url);
    }
    const reviews = new Map<string, { id: string; text: string; rating?: number; avatar?: string }>();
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
  return url && url.protocol === "https:" && url.hostname === "maps.google.com" && url.pathname === "/maps/api/staticmap"
    && center?.[0] === coord[0] && center[1] === coord[1];
}

async function openGraph(url: string, timeout: number) {
  try {
    const res = await fetchPublic(url, { signal: AbortSignal.timeout(timeout) });
    if (!res.ok) return;
    const tags: { title?: string; image?: string } = {};
    await new HTMLRewriter().on('meta[property="og:image"], meta[property="og:title"]', { element(e) {
      const key = e.getAttribute("property") === "og:title" ? "title" : "image";
      tags[key] ??= e.getAttribute("content")?.replaceAll("&amp;", "&");
    } }).transform(res).text();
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
  type: z.literal("FeatureCollection"), features: z.array(z.object({
    properties: z.object({
      "Google Maps URL": z.string().optional(), Title: z.string().optional(), Published: z.string().optional(),
      Location: z.object({ "Business Name": z.string().optional(), Address: z.string().optional() }).optional(),
    }),
  })),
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
    yield { handoff: true, url, title: field("Title"), folder: [list],
      note: [field("Note"), field("Comment")].filter(Boolean).join("\n") || undefined };
  }
  if (!header) throw new Error("Expected a Takeout Saved list CSV with Title and URL columns.");
}

const plugin = {
  id: "googlemaps", name: "Google Maps", site: "https://maps.google.com",
  loginUrl: maps,
  async *importFile(name, file) {
    const zip = /\.zip$/i.test(name);
    for await (const member of exportFiles(file, path => zip
      ? /(?:^|\/)(?:Saved\/[^/]+\.csv|Maps \(your places\)\/Saved Places\.json)$/i.test(path)
      : /\.(?:csv|json|geojson)$/i.test(path))) {
      const text = (await member.text()).replace(/^\uFEFF/, "");
      if (/\.csv$/i.test(member.name)) {
        yield* placeList(text, basename(member.name, extname(member.name)));
      } else {
        const data = savedPlaces.parse(JSON.parse(text));
        for (const { properties: p } of data.features) {
          const url = p["Google Maps URL"];
          if (!url || !/^https?:\/\//i.test(url)) continue;
          yield { handoff: true, url, title: p.Title || p.Location?.["Business Name"],
            note: p.Location?.Address, savedAt: p.Published, folder: ["Starred places"] };
        }
      }
    }
  },
  ...link,
  async fetch({ page }, url): Promise<Item | undefined> {
    if (!googleMapsUrl(url)) return;
    await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: 10_000 });
    const resolved = new URL(page.url());
    if (!googleMapsUrl(resolved)) return;
    const [item, reviews] = await Promise.all([
      plugin.fromUrl(url, { url: resolved.href, title: "Google Maps", siteName: "Google Maps", hasHtml: true,
        favicon: "https://www.google.com/images/branding/product/ico/web_maps_icon_32dp.ico" }),
      connectedReviews(page),
    ]);
    return item && reviews.length ? attachPlaceReviews(item, reviews) : item;
  },
  async fromUrl(url, page) {
    const item = await link.fromUrl!(url, page);
    if (!item) return;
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
    if (/^Find local businesses, view maps and get driving directions in Google Maps\.?$/i.test(item.text)) item.text = "";
    const [image, photo, contributions] = await Promise.all([
      coord ? centeredImage : details && placeImage(details.coord, page.image),
      website && item.title && placePhoto(website, item.title),
      place?.feature ? placeContributions(place.feature) : undefined,
    ]);
    if (image) {
      item.attachments = [{ type: "image", url: image }];
    }
    const photos = [...new Set([...(contributions?.photos ?? []), ...(photo ? [photo] : [])])];
    attachPhotos(item, [...photos, ...(contributions?.reviews.flatMap(r => r.avatar ? [r.avatar] : []) ?? [])]);
    item.meta = { ...item.meta, mapImage: image, placePhoto: photo, placeWebsite: website,
      place: place && { ...place.fields, photos, reviews: contributions?.reviews ?? [] } };
    return item;
  },
} satisfies Plugin;

export default plugin;
