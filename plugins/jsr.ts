import { definePackagePlugin, type PackageMeta } from "bookmarkio";

export type Meta = PackageMeta;

type Api = {
  scope: string;
  name: string;
  description: string | null;
  latestVersion: string | null;
  score: number | null;
  updatedAt: string;
  createdAt?: string;
  githubRepository: { owner: string; name: string } | null;
  runtimeCompat: Record<string, boolean | undefined> | null;
};

export default definePackagePlugin({
  id: "jsr",
  name: "JSR",
  site: "https://jsr.io",
  match(url) {
    const m = url.hostname === "jsr.io" ? /^\/@([a-z0-9-]+)\/([a-z0-9-]+)(?:@[^/]+)?(?:\/.*)?$/.exec(url.pathname) : null;
    return m ? `@${m[1]}/${m[2]}` : undefined;
  },
  canonicalUrl: (id) => `https://jsr.io/${id}`,
  install: (id) => `bunx jsr add ${id}`,
  async load(id, ctx) {
    const [scope, name] = id.slice(1).split("/") as [string, string];
    const p = await ctx.json<Api>(`https://api.jsr.io/scopes/${scope}/packages/${name}`);
    const pkgId = `@${p.scope}/${p.name}`;
    const gh = p.githubRepository;
    return {
      title: pkgId,
      createdAt: p.createdAt ?? p.updatedAt,
      meta: {
        name: pkgId,
        version: p.latestVersion ?? undefined,
        description: p.description?.trim() || undefined,
        score: p.score ?? undefined,
        updatedAt: p.updatedAt,
        tags: Object.entries(p.runtimeCompat ?? {}).filter(([, ok]) => ok).map(([r]) => r),
        repository: gh ? `https://github.com/${gh.owner}/${gh.name}` : undefined,
      },
    };
  },
});
