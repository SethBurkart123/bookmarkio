import { definePackagePlugin, type PackageMeta } from "bookmarkio";

export type Meta = PackageMeta;

type Api = {
  name: string;
  latest_stable_version: string | null;
  latest_version: string | null;
  updated_at: string;
  inserted_at: string;
  meta: {
    description: string | null;
    licenses: string[] | null;
    links: Record<string, string> | null;
  };
  downloads: { all?: number; recent?: number };
};

export default definePackagePlugin({
  id: "hex",
  name: "Hex",
  site: "https://hex.pm",
  match: (url) => (url.hostname === "hex.pm" ? /^\/packages\/(\w+)(?:\/[^/]+)?\/?$/.exec(url.pathname)?.[1] : undefined),
  canonicalUrl: (name) => `https://hex.pm/packages/${name}`,
  install: (name, meta) => (meta.version ? `{:${name}, "~> ${meta.version}"}` : undefined),
  async load(name, ctx) {
    const p = await ctx.json<Api>(`https://hex.pm/api/packages/${encodeURIComponent(name)}`);
    const links = Object.values(p.meta.links ?? {});
    return {
      title: p.name,
      createdAt: p.inserted_at,
      meta: {
        name: p.name,
        version: p.latest_stable_version ?? p.latest_version ?? undefined,
        description: p.meta.description?.trim() || undefined,
        downloads: p.downloads.all,
        recentDownloads: p.downloads.recent,
        recentLabel: "recent downloads",
        license: p.meta.licenses?.join(", ") || undefined,
        updatedAt: p.updated_at,
        repository: links.find((l) => /github\.com|gitlab\.com/.test(l)) ?? links[0],
      },
    };
  },
});
