import { homedir } from "node:os";
import { join } from "node:path";

export const HOME = process.env.BOOKMARKEST_HOME ?? join(homedir(), "Library/Application Support/bookmarkest");
export const PORT = Number(process.env.BOOKMARKEST_PORT ?? 4747);

export const paths = {
  db: join(HOME, "bookmarkest.db"),
  searchDb: join(HOME, "search.db"), // the Text engine's EmbeddingGemma index, where it has always been
  search: join(HOME, "search"), // a folder per search plugin, its own
  profiles: join(HOME, "profiles"),
  media: join(HOME, "media"),
  captures: join(HOME, "captures"),
  personal: join(HOME, "plugins"), // the user's own plugins: written over MCP or installed from a Git source
  sources: join(HOME, "sources"), // clones of Git sources
  plugins: process.env.BOOKMARKEST_PLUGINS ?? join(import.meta.dir, "../plugins"),
};
