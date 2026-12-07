import { homedir } from "node:os";
import { join } from "node:path";

export const HOME = process.env.BOOKMARKEST_HOME ?? join(homedir(), ".bookmarkest");
export const PORT = Number(process.env.BOOKMARKEST_PORT ?? 4747);

export const paths = {
  db: join(HOME, "bookmarkest.db"),
  searchDb: join(HOME, "search.db"),
  profiles: join(HOME, "profiles"),
  media: join(HOME, "media"),
  captures: join(HOME, "captures"),
  plugins: process.env.BOOKMARKEST_PLUGINS ?? join(import.meta.dir, "../plugins"),
};
