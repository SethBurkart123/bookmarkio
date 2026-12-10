import type { z } from "zod";
import * as contracts from "./contracts";
import type {
  Attachment,
  Bookmark,
  Handoff,
  Item,
  LinkMeta,
  MatchResult,
  MetricItem,
  Plugin,
  PublicContext,
  View,
} from "./contracts";
import { fetchPublic } from "./outbound";
import { articleContent, articleText, renderArticle } from "../plugins/shared/article";
import { importFile as importBookmarkFile, parseChromium } from "../plugins/shared/bookmark-file";
import { csvRows } from "../plugins/shared/csv";
import { exportFiles } from "../plugins/shared/export-files";
import { localBookmarks } from "../plugins/shared/local-bookmarks";
import { thread, threadCss } from "../plugins/shared/thread";
import { blocks } from "./view";

export * from "./contracts";
export { fetchPublic } from "./outbound";
export { articleContent, articleText, renderArticle } from "../plugins/shared/article";
export { importFile as importBookmarkFile, parseChromium, type Entry as BookmarkFileEntry } from "../plugins/shared/bookmark-file";
export { csvRows } from "../plugins/shared/csv";
export { exportFiles } from "../plugins/shared/export-files";
export { thread, threadCss } from "../plugins/shared/thread";

// ---- Formatting & text helpers ----

const HTML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Decode named and numeric HTML entities. */
export function decodeHtml(input: string): string {
  return input.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] !== "#") return HTML_ENTITIES[e.toLowerCase()] ?? m;
    const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
}

const compactFmt = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const fullFmt = new Intl.NumberFormat();
const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const dateTimeFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const monthDayFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const relFmt = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const REL_UNITS = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]] as const;

export const formatCount = (n: number) => compactFmt.format(n);
export const formatFull = (n: number) => fullFmt.format(n);

export function formatDate(iso: string | Date): string {
  const d = iso instanceof Date ? iso : new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : dateFmt.format(d);
}

export function formatDateTime(iso: string | Date): string {
  const d = iso instanceof Date ? iso : new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : dateTimeFmt.format(d);
}

export function formatRelative(iso: string | Date): string {
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const seconds = (d.getTime() - Date.now()) / 1000;
  const [unit, size] = REL_UNITS.find(([, s]) => Math.abs(seconds) >= s) ?? REL_UNITS[5];
  return relFmt.format(Math.round(seconds / size), unit);
}

/** "5m", "3h", "Mar 3", "Mar 3, 2024". */
export function formatShortTime(iso: string | Date): string {
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const s = (Date.now() - d.getTime()) / 1000;
  if (d.getFullYear() !== new Date().getFullYear()) return dateFmt.format(d);
  if (s < 3600) return `${Math.max(1, Math.floor(s / 60))}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return monthDayFmt.format(d);
}

/** 75 -> "1:15", 3675 -> "1:01:15". */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (m >= 60 ? `${Math.floor(m / 60)}:${pad(m % 60)}` : String(m)) + `:${pad(s % 60)}`;
}

// ---- PublicContext factory ----

export function createPublicContext(
  url: URL,
  getPage: () => Promise<LinkMeta>,
  defaultTimeoutMs = 8_000,
): PublicContext {
  let cachedPage: Promise<LinkMeta> | undefined;
  const page = () => (cachedPage ??= getPage());

  const safeFetch: PublicContext["fetch"] = (target, init) => {
    const headers = new Headers(init?.headers);
    if (!headers.has("User-Agent")) headers.set("User-Agent", "bookmarkio");
    return fetchPublic(target, {
      ...init,
      headers,
      signal: init?.signal ?? AbortSignal.timeout(defaultTimeoutMs),
    });
  };

  return {
    fetch: safeFetch,
    async json<T = any>(target: string | URL, schema?: z.ZodType<T>, init?: RequestInit): Promise<T> {
      const headers = new Headers(init?.headers);
      if (!headers.has("Accept")) headers.set("Accept", "application/json");
      const res = await safeFetch(target, { ...init, headers });
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(String(target)).hostname}`);
      const data = await res.json();
      return schema ? schema.parse(data) : (data as T);
    },
    async text(target: string | URL, init?: RequestInit): Promise<string> {
      const res = await safeFetch(target, init);
      if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(String(target)).hostname}`);
      return res.text();
    },
    page,
    article(source, baseUrl, opts) {
      const rich = articleContent(source, baseUrl, opts);
      return {
        content: rich.content,
        text: articleText(rich.content),
        attachments: rich.attachments ?? [],
      };
    },
    async fallback<Meta = Record<string, unknown>>(overrides: Partial<Item<Meta>> = {}): Promise<Item<Meta>> {
      const p = await page();
      return {
        externalId: p.url || url.href,
        url: p.url || url.href,
        title: p.title,
        text: p.description ?? "",
        author: p.author,
        createdAt: p.publishedAt,
        site: { name: p.siteName, icon: p.favicon },
        attachments: p.image ? [{ type: "image", url: p.image }] : [],
        ...overrides,
      };
    },
  };
}

// ---- Plugin factories ----

/** Typed identity helper for defining a plugin with strongly typed `meta`. */
export function definePlugin<Meta = Record<string, unknown>>(plugin: Plugin<Meta>): Plugin<Meta> {
  return plugin;
}

export interface PackageMeta {
  name?: string;
  version?: string;
  description?: string;
  install?: string;
  downloads?: number;
  downloadsLabel?: string;
  recentDownloads?: number;
  recentLabel?: string;
  stars?: number;
  score?: number;
  license?: string;
  language?: string;
  updatedAt?: string;
  repository?: string;
  homepage?: string;
  tags?: string[];
  content?: string;
  readme?: { code?: boolean; text: string }[];
  extra?: MetricItem[];
}

export interface PackagePluginSpec {
  id: string;
  name: string;
  site: string;
  /** Return the package identifier if the URL belongs to this registry, else undefined/false. */
  match(url: URL): string | undefined | false;
  canonicalUrl(id: string): string;
  install?(id: string, meta: PackageMeta): string | undefined;
  /** Optional title formatter (defaults to package id). */
  title?(id: string, meta: PackageMeta): string;
  load(id: string, ctx: PublicContext): Promise<{
    title?: string;
    author?: string;
    createdAt?: string;
    attachments?: Attachment[];
    meta: PackageMeta;
  }>;
}

/** Shared factory for package & artifact registries (npm, crates, PyPI, RubyGems, Hex, Packagist, JSR, Homebrew, Docker Hub). */
export function definePackagePlugin(spec: PackagePluginSpec): Plugin<PackageMeta> {
  return {
    id: spec.id,
    name: spec.name,
    site: spec.site,
    match(url): MatchResult {
      const id = spec.match(url);
      return id ? { externalId: id, url: spec.canonicalUrl(id) } : undefined;
    },
    async read(url, ctx) {
      const id = spec.match(url);
      if (!id) return;
      const canonical = spec.canonicalUrl(id);
      try {
        const loaded = await spec.load(id, ctx);
        const title = loaded.title ?? spec.title?.(id, loaded.meta) ?? id;
        const text = [title, loaded.meta.description, ...(loaded.meta.tags ?? []), articleText(loaded.meta.content)]
          .filter(Boolean)
          .join("\n");
        return {
          externalId: id,
          url: canonical,
          title,
          author: loaded.author,
          createdAt: loaded.createdAt,
          text,
          attachments: loaded.attachments ?? [],
          meta: { name: id, ...loaded.meta },
        };
      } catch {
        const p = await ctx.page();
        const meta: PackageMeta = { name: id, description: p.description, tags: [] };
        return {
          externalId: id,
          url: canonical,
          title: id,
          text: p.description ?? id,
          attachments: [],
          meta,
        };
      }
    },
    render(b, view): View {
      const m = (b.meta ?? {}) as PackageMeta;
      const name = b.title ?? m.name ?? b.externalId;
      const install = m.install ?? spec.install?.(m.name ?? b.externalId, m);
      const repoLabel = (href: string) => {
        const u = URL.parse(href);
        if (!u) return href;
        const cleaned = href.replace(/^https?:\/\/(www\.)?(github\.com\/)?/, "").replace(/\/$/, "");
        return cleaned || u.hostname;
      };
      const home = m.homepage && !m.homepage.startsWith(m.repository ?? " ") ? m.homepage : undefined;
      const metrics: MetricItem[] = [
        ...(m.downloads != null ? [{ icon: "download" as const, value: m.downloads, label: m.downloadsLabel ?? "downloads" }] : []),
        ...(m.recentDownloads != null ? [{ value: m.recentDownloads, label: m.recentLabel ?? "recent" }] : []),
        ...(m.stars != null ? [{ icon: "star" as const, value: m.stars, label: "stars" }] : []),
        ...(m.score != null ? [{ icon: "award" as const, value: `${m.score}%`, label: "score" }] : []),
        ...(m.language ? [{ label: m.language }] : []),
        ...(m.license ? [{ icon: "license" as const, label: m.license }] : []),
        ...(m.updatedAt ? [{ time: m.updatedAt }] : b.createdAt ? [{ time: b.createdAt }] : []),
        ...(m.repository ? [{ icon: "git-pull" as const, label: repoLabel(m.repository), url: m.repository }] : []),
        ...(home ? [{ icon: "link" as const, label: URL.parse(home)?.hostname ?? home, url: home }] : []),
        ...(m.extra ?? []),
      ];
      const legacyReadme = !m.content && m.readme?.length
        ? m.readme.slice(0, 10).map((r) => (r.code ? { kind: "code" as const, code: r.text } : { kind: "text" as const, content: r.text }))
        : [];
      return {
        blocks: blocks(
          { kind: "title", text: name, suffix: m.version },
          m.description && { kind: "text", content: m.description, clamp: view === "card" ? 3 : undefined },
          install && { kind: "code", code: install, copyable: true, compact: true },
          m.tags && m.tags.length > 0 && { kind: "chips", items: m.tags.map((label) => ({ label })), singleLine: view === "card" },
          metrics.length > 0 && { kind: "metrics", items: metrics },
          view === "detail" && m.content && { kind: "article", html: m.content },
          ...(view === "detail" ? legacyReadme : []),
        ),
      };
    },
  };
}

/** Shared factory for local web browser bookmark plugins (Chrome, Safari, Firefox, Arc, etc.). */
export function defineBrowserPlugin(
  id: string,
  name: string,
  site: string,
  family: "chromium" | "firefox" | "safari",
  ...dirs: string[]
): Plugin {
  return localBookmarks(id, name, site, family, ...dirs);
}

/** Normalize a Meta export UTF-8-encoded-as-Latin1 string. */
export function metaText(s?: string): string | undefined {
  if (!s || !/[^\x00-\x7f]/.test(s) || /[^\x00-\xff]/.test(s)) return s;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(s, (c) => c.charCodeAt(0)));
  } catch {
    return s;
  }
}

export function* savedLink(href?: string, title?: string, seconds?: number, folder?: string): Iterable<Handoff> {
  const url = href && URL.parse(href);
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return;
  const date = seconds === undefined ? undefined : new Date(seconds * 1000);
  yield {
    handoff: true as const,
    url: url.href,
    title: metaText(title),
    folder: folder ? [metaText(folder)!] : undefined,
    savedAt: date && Number.isFinite(date.getTime()) ? date.toISOString() : undefined,
  };
}

/** Standard web-link renderer (reusable by link-holding plugins like Pocket, Raindrop, Keep, etc.). */
export function renderLinkBookmark(b: Bookmark, view: "card" | "detail"): View {
  const m = (b.meta ?? {}) as { siteName?: string; favicon?: string; authorAvatar?: string; authorHandle?: string; authorVerified?: boolean };
  const image = b.attachments.find((a) => a.type === "image");
  const videoIdx = b.attachments.findIndex((a) => a.type === "video");
  const video = videoIdx >= 0 ? b.attachments[videoIdx] : undefined;
  const site = b.site ?? (m.siteName ? { name: m.siteName, icon: m.favicon } : undefined);
  // Older saves stored handle as "Name (handle)".
  const legacy = /^(.+?)\s*\(([\w.]+)\)$/.exec(b.author ?? "");
  const authorName = b.creator?.name ?? legacy?.[1] ?? b.author;
  const authorHandle = b.creator?.handle ?? (m.authorHandle ?? legacy?.[2])?.replace(/^@/, "");
  const authorAvatar = b.creator?.avatar ?? m.authorAvatar;
  const authorVerified = b.creator?.verified ?? m.authorVerified;
  const richAuthor = authorName && (video || authorAvatar || authorHandle || authorVerified)
    ? { name: authorName, handle: authorHandle, avatar: authorAvatar, verified: authorVerified, url: b.creator?.url }
    : undefined;
  const repeats = !!(b.title && b.text && (b.text.includes(b.title) || b.title.includes(b.text.split("\n")[0]!)));

  if (video) {
    return {
      blocks: blocks(
        richAuthor ? { kind: "header", author: richAuthor, time: view === "detail" ? b.createdAt : undefined }
          : site ? { kind: "header", site, time: view === "detail" ? b.createdAt : undefined } : undefined,
        view === "card" && !repeats && b.title && { kind: "title", text: b.title },
        view === "card" && b.text && { kind: "text", content: b.text, clamp: 3 },
        {
          kind: "media",
          items: [{
            type: "video",
            src: video.path ? contracts.mediaSrc(video) : undefined,
            poster: image ? contracts.mediaSrc(image) : video.poster,
            playAttachment: video.path ? undefined : view === "detail" ? videoIdx : "",
            url: b.url,
            portrait: true,
          }],
        },
        view === "detail" && !repeats && b.title && { kind: "title", text: b.title },
        view === "detail" && b.text && { kind: "text", content: b.text },
      ),
    };
  }

  return {
    blocks: blocks(
      site && { kind: "header", site },
      richAuthor && { kind: "header", author: richAuthor },
      view === "detail" && image && {
        kind: "media",
        items: [{ type: "image", src: contracts.mediaSrc(image), width: image.width ?? 1200, height: image.height ?? 628, aspect: 1.91, url: b.url }],
      },
      b.title && { kind: "title", text: b.title },
      view === "detail" && ((!richAuthor && b.author) || b.createdAt) && {
        kind: "metrics",
        items: [
          ...(!richAuthor && b.author ? [{ label: b.author }] : []),
          ...(b.createdAt ? [{ time: b.createdAt }] : []),
        ],
      },
      b.text && { kind: "text", content: b.text, clamp: view === "card" ? 3 : undefined },
      view === "card" && image && {
        kind: "media",
        items: [{ type: "image", src: contracts.mediaSrc(image), width: image.width ?? 1200, height: image.height ?? 628, aspect: 1.91 }],
      },
    ),
  };
}

/** Shared helper for plugins that claim fallback permalinks when behind a login wall. */
export function platformLink(
  name: string,
  fallback: (url: URL) => string | undefined,
): Pick<Plugin, "match" | "read" | "render"> {
  return {
    match(url): MatchResult {
      return fallback(url) ? { externalId: url.href, url: url.href } : undefined;
    },
    async read(url, ctx) {
      const label = fallback(url);
      if (!label) return;
      const page = await ctx.page();
      const { article, attachments = [] } = page.extractArticle?.() ?? {};
      if (page.isPdf) attachments.push({ type: "other", url: page.url });
      if (page.image && !attachments.some((a) => a.url === page.image)) attachments.unshift({ type: "image", url: page.image });
      if (!page.video && label.endsWith(" reel") && !attachments.some((a) => a.type === "video")) attachments.push({ type: "video", url: url.href });
      const generic =
        !page.title ||
        [url.hostname, page.siteName].some((host) => host.toLowerCase() === page.title.toLowerCase()) ||
        /^(?:www\.)?[\w.-]+\.com$/i.test(page.title) ||
        /^(facebook|instagram|google maps|google keep|raindrop\.io|pocket)$/i.test(page.title) ||
        /log in|sign in|login • instagram/i.test(page.title);
      return {
        externalId: url.href,
        url: url.href,
        title: generic ? label : page.title,
        text: page.description ?? "",
        author: page.author,
        createdAt: page.publishedAt,
        site: { name, icon: page.favicon },
        article,
        attachments,
        meta: { siteName: name, favicon: page.favicon },
      };
    },
    render: renderLinkBookmark,
  };
}
