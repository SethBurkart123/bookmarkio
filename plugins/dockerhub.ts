import { definePackagePlugin, type PackageMeta } from "bookmarkio";

export type Meta = PackageMeta;

type Api = {
  name: string;
  namespace: string;
  description: string | null;
  star_count: number;
  pull_count: number;
  last_updated: string | null;
};

const image = (id: string) => (id.startsWith("library/") ? id.slice(8) : id);

export default definePackagePlugin({
  id: "dockerhub",
  name: "Docker Hub",
  site: "https://hub.docker.com",
  match(url) {
    const m = url.hostname === "hub.docker.com" ? /^\/(?:_|r\/([\w.-]+))\/([\w.-]+)(?:\/.*)?$/.exec(url.pathname) : null;
    if (!m) return undefined;
    return `${m[1] ?? "library"}/${m[2]!}`;
  },
  canonicalUrl(id) {
    const [ns, name] = id.split("/") as [string, string];
    return ns === "library" ? `https://hub.docker.com/_/${name}` : `https://hub.docker.com/r/${ns}/${name}`;
  },
  title: (id) => image(id),
  install: (id) => `docker pull ${image(id)}`,
  async load(id, ctx) {
    const [ns, name] = id.split("/") as [string, string];
    const r = await ctx.json<Api>(`https://hub.docker.com/v2/repositories/${ns}/${name}/`);
    const fullId = `${r.namespace}/${r.name}`;
    return {
      title: image(fullId),
      meta: {
        name: image(fullId),
        description: r.description?.trim() || undefined,
        downloads: r.pull_count,
        downloadsLabel: "pulls",
        stars: r.star_count,
        updatedAt: r.last_updated ?? undefined,
      },
    };
  },
});
