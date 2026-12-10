import { definePackagePlugin, type PackageMeta } from "bookmarkio";

export type Meta = PackageMeta;

const LINK = /^\/package\/((?:@[^/]+\/)?[^/]+)(?:\/v\/[^/]+)?\/?$/;

const repo = (r?: string | { url?: string }) => {
  const u = (typeof r === "string" ? r : r?.url)
    ?.replace(/^git\+|\.git$/g, "")
    .replace(/^git:\/\//, "https://")
    .replace(/^git@([^:]+):/, "https://$1/")
    .replace(/^(?:github:)?([\w.-]+\/[\w.-]+)$/, "https://github.com/$1");
  return u && /^https?:\/\//.test(u) ? u : undefined;
};
const web = (u?: string) => (u && /^https?:\/\//.test(u) ? u : undefined);

/** npm packages from their npmjs.com page, read from the public registry and download counts. */
export default definePackagePlugin({
  id: "npm",
  name: "npm",
  site: "https://www.npmjs.com",
  match(url) {
    const path = /^(www\.)?npmjs\.com$/.test(url.hostname) ? url.pathname.match(LINK)?.[1] : undefined;
    return path ? decodeURIComponent(path) : undefined;
  },
  canonicalUrl: (name) => `https://www.npmjs.com/package/${name}`,
  install: (name) => `npm i ${name}`,
  async load(name, ctx) {
    const [p, week] = await Promise.all([
      ctx.json<any>(`https://registry.npmjs.org/${name.replace("/", "%2f")}`),
      ctx.json<{ downloads?: number }>(`https://api.npmjs.org/downloads/point/last-week/${name}`).catch(() => undefined),
    ]);
    const version: string = p["dist-tags"].latest;
    const v = p.versions[version];
    const readme = p.readme || v.readme || "";
    const repository = repo(v.repository);
    const github = repository?.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/?$/i)?.[1];
    const ref = typeof v.gitHead === "string" && /^[a-f\d]{40}$/i.test(v.gitHead) && v.gitHead;
    const directory = typeof v.repository?.directory === "string"
      ? v.repository.directory.split("/").filter(Boolean).map(encodeURIComponent).join("/") + "/"
      : "";
    const base = github && ref ? `https://github.com/${github}/blob/${ref}/${directory}README.md` : `https://www.npmjs.com/package/${name}/`;
    const imageBase = github && ref ? `https://raw.githubusercontent.com/${github}/${ref}/${directory}README.md` : base;
    const rich = ctx.article(readme, base, { imageBase });
    const author = typeof v.author === "string" ? v.author.replace(/\s*[<(].*$/, "") : v.author?.name;
    return {
      title: name,
      author: author || v.maintainers?.[0]?.name,
      createdAt: p.time?.[version],
      attachments: rich.attachments,
      meta: {
        name,
        version,
        description: v.description,
        license: typeof v.license === "string" ? v.license : v.license?.type,
        downloads: week?.downloads,
        downloadsLabel: "weekly downloads",
        repository,
        homepage: web(v.homepage),
        tags: Array.isArray(v.keywords) ? v.keywords.filter((k: unknown): k is string => typeof k === "string") : [],
        content: rich.content,
      },
    };
  },
});
