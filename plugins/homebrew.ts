import { definePackagePlugin, type PackageMeta } from "bookmarkio";

export type Meta = PackageMeta;

type Api = {
  desc: string | null;
  homepage: string | null;
  license?: string | null;
  versions?: { stable: string | null };
  version?: string;
  analytics?: { install?: { "30d"?: Record<string, number> } };
};

function parseId(id: string): { kind: "formula" | "cask"; name: string } {
  const idx = id.indexOf(":");
  if (idx === -1) return { kind: "formula", name: id };
  return { kind: id.slice(0, idx) === "cask" ? "cask" : "formula", name: id.slice(idx + 1) };
}

export default definePackagePlugin({
  id: "homebrew",
  name: "Homebrew",
  site: "https://brew.sh",
  match(url) {
    const m = url.hostname === "formulae.brew.sh" ? /^\/(formula|cask)\/([\w@.+-]+)\/?$/.exec(url.pathname) : null;
    return m ? `${m[1]}:${m[2]}` : undefined;
  },
  canonicalUrl(id) {
    const { kind, name } = parseId(id);
    return `https://formulae.brew.sh/${kind}/${name}`;
  },
  title: (id) => parseId(id).name,
  install(id) {
    const { kind, name } = parseId(id);
    return `brew install ${kind === "cask" ? "--cask " : ""}${name}`;
  },
  async load(id, ctx) {
    const { kind, name } = parseId(id);
    const a = await ctx.json<Api>(`https://formulae.brew.sh/api/${kind}/${encodeURIComponent(name)}.json`);
    return {
      title: name,
      meta: {
        name,
        install: `brew install ${kind === "cask" ? "--cask " : ""}${name}`,
        version: a.versions?.stable ?? a.version ?? undefined,
        description: a.desc?.trim() || undefined,
        downloads: a.analytics?.install?.["30d"]?.[name],
        downloadsLabel: "installs (30d)",
        license: a.license ?? undefined,
        homepage: a.homepage ?? undefined,
      },
    };
  },
});
