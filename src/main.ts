import { createAccess } from "./access";
import { moveLinks } from "./links";
import { createMedia } from "./media";
import { createSearchIndex } from "./search";
import { serve } from "./server";
import { store } from "./store";
import { createSync } from "./sync";

const access = createAccess();
moveLinks();
const index = createSearchIndex(store.bookmarks().map((b) => b.id));
const media = createMedia();
const sync = createSync({ access, media, index });
void index.reindex(); // every engine skips what it has, so only a new, swapped or cancelled index is built
sync.start();
const server = serve({ access, media, index, sync });
console.log(`bookmarkest listening on ${server.url}`);
