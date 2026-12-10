import { definePackagePlugin, type PackageMeta } from "bookmarkio";

export type Meta = PackageMeta;

type Api = {
  name: string;
  version: string;
  info: string | null;
  downloads: number;
  licenses: string[] | null;
  version_created_at: string;
  homepage_uri: string | null;
  source_code_uri: string | null;
};

export default definePackagePlugin({
  id: "rubygems",
  name: "RubyGems",
  site: "https://rubygems.org",
  match: (url) => (url.hostname === "rubygems.org" ? /^\/gems\/([\w.-]+)(?:\/versions\/[^/]+)?\/?$/.exec(url.pathname)?.[1] : undefined),
  canonicalUrl: (name) => `https://rubygems.org/gems/${name}`,
  install: (name) => `gem install ${name}`,
  async load(name, ctx) {
    const g = await ctx.json<Api>(`https://rubygems.org/api/v1/gems/${encodeURIComponent(name)}.json`);
    return {
      title: g.name,
      createdAt: g.version_created_at,
      meta: {
        name: g.name,
        version: g.version,
        description: g.info?.trim() || undefined,
        downloads: g.downloads,
        license: g.licenses?.join(", ") || undefined,
        updatedAt: g.version_created_at,
        repository: g.source_code_uri ?? g.homepage_uri ?? undefined,
      },
    };
  },
});
