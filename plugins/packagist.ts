import { definePackagePlugin, type PackageMeta } from "bookmarkio";

export type Meta = PackageMeta;

type Api = {
  package: {
    name: string;
    description: string | null;
    time: string;
    repository: string | null;
    downloads: { total: number; monthly: number };
    favers: number;
    github_stars?: number;
    language: string | null;
  };
};

export default definePackagePlugin({
  id: "packagist",
  name: "Packagist",
  site: "https://packagist.org",
  match: (url) => (url.hostname === "packagist.org" ? /^\/packages\/([\w.-]+\/[\w.-]+?)(?:\.json)?\/?$/.exec(url.pathname)?.[1] : undefined),
  canonicalUrl: (name) => `https://packagist.org/packages/${name}`,
  install: (name) => `composer require ${name}`,
  async load(name, ctx) {
    const { package: p } = await ctx.json<Api>(`https://packagist.org/packages/${name}.json`);
    return {
      title: p.name,
      createdAt: p.time,
      meta: {
        name: p.name,
        description: p.description?.trim() || undefined,
        downloads: p.downloads.total,
        recentDownloads: p.downloads.monthly,
        recentLabel: "monthly",
        stars: p.github_stars ?? p.favers,
        language: p.language ?? undefined,
        repository: p.repository ?? undefined,
      },
    };
  },
});
