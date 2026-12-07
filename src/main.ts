import { createAccess } from "./access";
import { moveLinks } from "./links";
import { createMedia } from "./media";
import { createSearchIndex } from "./search";
import { serve } from "./server";
import { store } from "./store";
import { createSync } from "./sync";

const access = createAccess();
moveLinks();
const bookmarks = store.bookmarks();
const index = createSearchIndex(bookmarks.map((b) => b.id));
const media = createMedia();
const sync = createSync({ access, media, index });
for (const b of bookmarks) void index.upsert(b); // rebuilds a swapped or empty index
sync.start();
const server = serve({ access, media, index, sync });
console.log(`bookmarkest listening on ${server.url}`);
