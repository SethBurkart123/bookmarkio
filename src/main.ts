import { createAccess } from "./access";
import { startEnrich } from "./enrich";
import { moveLinks, reclaimWebLinks } from "./links";
import { createMedia } from "./media";
import { clearPluginCache } from "./plugins";
import { createSearchIndex } from "./search";
import { serve } from "./server";
import { emit, store } from "./store";
import { createSync } from "./sync";
import { createUpdater } from "./updates";

const access = createAccess();
moveLinks();
await reclaimWebLinks();
const index = createSearchIndex(store.bookmarkIds());
const media = createMedia();
const sync = createSync({ access, media, index });
const updater = createUpdater({
  onPluginsUpdated: () => {
    clearPluginCache();
    emit({ type: "plugins" });
  },
});
void index.reindex(); // every engine skips what it has, so only a new, swapped or cancelled index is built
startEnrich(index, access, undefined, media);
sync.start();
updater.start();
const server = serve({ access, media, index, sync, updater });
console.log(`bookmarkio listening on ${server.url}`);

// Playwright's own SIGTERM handler closes its browsers but leaves the process running.
const stop = () => {
  updater.stop();
  void access.close().finally(() => process.exit(0));
};
process.on("SIGTERM", stop).on("SIGINT", stop);
