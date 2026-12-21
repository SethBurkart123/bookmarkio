import { useEffect, useRef, useState } from "react";
import type { Bookmark, RenderedBookmark } from "../../../src/contracts.ts";
import { api } from "../../../ui/api.ts";
import { Transcript } from "../../../ui/clip.tsx";
import { Backlinks } from "../../../ui/notes/backlinks.tsx";
import { Note } from "../../../ui/notes/note.tsx";
import { flush } from "../../../ui/notes/save.ts";
import { Players } from "../../../ui/player.tsx";
import { PluginView } from "../../../ui/plugin-view.tsx";
import { Reader } from "../../../ui/reader.tsx";
import { Spinner } from "@/components/ui/spinner";
import { exposed, post } from "../bridge.ts";

/**
 * An opened bookmark: the post or its archived article as the desktop draws it, its transcript and players, then the
 * note and the pages that cite it. The title, tags, archive, share and delete are the app's own bar and sheets.
 */
export function PostSurface({ id }: { id: string }) {
  const [b, setB] = useState<RenderedBookmark | null>();
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const [reloading, setReloading] = useState(false);
  const current = useRef(id);
  current.current = id;

  const load = () =>
    api("GET /api/bookmarks/:id", { id, query: { view: "detail" } }).then(
      (next) => current.current === id && setB(next),
      (e: Error) => {
        if (e.message.startsWith("Unknown bookmark")) setB(null);
        else throw e;
      },
    );
  useEffect(() => {
    exposed.flush = () => flush(`note:${id}`);
    void load();
    // The app asks again after its own edits (tags, archive) so both sides show the same post.
    const again = () => void load();
    addEventListener("bookmarkio:reload", again);
    return () => removeEventListener("bookmarkio:reload", again);
  }, [id]);

  const saved = (next: Bookmark) => setB((prev) => (prev?.id === next.id ? { ...prev, ...next } : prev));
  const reload = (replies?: boolean) => {
    setReloading(true);
    return api("POST /api/bookmarks/:id/refresh", { id, body: { replies } })
      .then((next) => setB((prev) => (prev?.id === next.id ? next : prev)))
      .finally(() => setReloading(false));
  };

  if (b === null) return <p className="p-6 text-muted-foreground">This post was removed with its account.</p>;
  if (!b) return <Spinner className="m-auto mt-24 size-5 text-muted-foreground" />;
  return (
    <div data-surface="post" className="mx-auto grid w-full max-w-240 gap-8 px-5 pt-4 pb-[calc(3rem+env(safe-area-inset-bottom))]">
      <div className="grid min-w-0 content-start gap-6">
        {b.article ? (
          <Reader b={b} article={b.article} refreshing={reloading} onRefresh={() => void reload().catch((e: Error) => post({ type: "error", message: e.message, unreachable: false }))} />
        ) : (
          <PluginView bookmark={b} ref={setBody} mode="detail" playable className="min-w-0" onAction={(action) => reload(action === "replies")} />
        )}
        {!!b.transcript?.length && <Transcript b={b} transcript={b.transcript} body={body} onSaved={saved} />}
      </div>
      <Players body={body} transcript={b.transcript} />
      <div className="grid content-start gap-6 border-t pt-6">
        <section className="grid gap-2">
          <h3 className="font-medium text-muted-foreground text-xs">Note</h3>
          <Note id={b.id} note={b.note ?? ""} onSaved={saved} />
        </section>
        <Backlinks id={b.id} />
      </div>
    </div>
  );
}
