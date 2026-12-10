import { createAccess } from "./access";
import { startEnrich } from "./enrich";
import { moveLinks, reclaimWebLinks } from "./links";
import { createMedia } from "./media";
import { createSearchIndex } from "./search";
import { serve } from "./server";
import { store } from "./store";
import { createSync } from "./sync";

const access = createAccess();
moveLinks();
await reclaimWebLinks();
const index = createSearchIndex(store.bookmarkIds());
const media = createMedia();
const sync = createSync({ access, media, index });
void index.reindex(); // every engine skips what it has, so only a new, swapped or cancelled index is built
startEnrich(index, access, undefined, media);
sync.start();
const server = serve({ access, media, index, sync });
console.log(`bookmarkio listening on ${server.url}`);

// Playwright's own SIGTERM handler closes its browsers but leaves the process running.
const stop = () => access.close().finally(() => process.exit(0));
process.on("SIGTERM", stop).on("SIGINT", stop);
