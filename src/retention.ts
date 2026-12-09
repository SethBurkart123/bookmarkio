import { db, store } from "./store";
import type { SearchIndex } from "./contracts";

import { suggestTags, type Row, type Suggestion } from "../sync-server/tag-suggestions";
export type { Suggestion } from "../sync-server/tag-suggestions";

export async function suggestions(index: SearchIndex): Promise<Suggestion[]> {
  const rows = db
    .query<Row, []>(
      `SELECT id, coalesce(doc->>'$.title','') title,
    substr(doc->>'$.text',1,1600) text, coalesce(doc->>'$.tags','[]') tags FROM bookmarks`,
    )
    .all();
  return suggestTags(rows, Object.keys(store.setting("tags", {})), index.semanticMatches?.bind(index));
}
