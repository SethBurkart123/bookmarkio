import { definePackagePlugin, type PackageMeta } from "bookmarkio";

export type Meta = PackageMeta;

type Api = {
  crate: {
    name: string;
    description: string | null;
    newest_version: string;
    max_stable_version: string | null;
    downloads: number;
    updated_at: string;
    created_at: string;
    repository: string | null;
    keywords: string[] | null;
    categories: string[] | null;
  };
  versions?: { num: string; license: string | null }[];
};

export default definePackagePlugin({
  id: "crates",
  name: "crates.io",
  site: "https://crates.io",
  match: (url) => (url.hostname === "crates.io" ? /^\/crates\/([\w-]+)(?:\/[^/]+)?\/?$/.exec(url.pathname)?.[1] : undefined),
  canonicalUrl: (name) => `https://crates.io/crates/${name}`,
  install: (name) => `cargo add ${name}`,
  async load(name, ctx) {
    const { crate: c, versions } = await ctx.json<Api>(`https://crates.io/api/v1/crates/${encodeURIComponent(name)}`);
    const version = c.max_stable_version ?? c.newest_version;
    return {
      title: c.name,
      createdAt: c.created_at,
      meta: {
        name: c.name,
        version,
        description: c.description?.trim() || undefined,
        downloads: c.downloads,
        license: versions?.find((v) => v.num === version)?.license ?? undefined,
        updatedAt: c.updated_at,
        tags: [...(c.keywords ?? []), ...(c.categories ?? [])],
        repository: c.repository ?? undefined,
      },
    };
  },
});
