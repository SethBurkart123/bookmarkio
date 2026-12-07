import { createAccess } from "./access";
import { ADDED } from "./links";
import { createMedia } from "./media";
import { createSearchIndex } from "./search";
import { serve } from "./server";
import { store } from "./store";
import { createSync } from "./sync";

const access = createAccess();
const index = createSearchIndex();
const media = createMedia();
const sync = createSync({ access, media, index });
// shortcut: links added before the rename sat in "Links"; delete once every install has started once since.
for (const b of store.bookmarks({ collection: "Links" })) store.saveBookmark({ ...b, collections: b.collections.map((c) => (c === "Links" ? ADDED : c)) });
for (const b of store.bookmarks()) void index.upsert(b); // rebuilds a swapped or empty index
sync.start();
const server = serve({ access, media, index, sync });
console.log(`bookmarkest listening on ${server.url}`);
