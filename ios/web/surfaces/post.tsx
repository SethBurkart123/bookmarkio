import { useEffect, useRef, useState } from "react";
import { exposed, post } from "../bridge.ts";
import type { Bookmark, RenderedBookmark } from "../../../ui/embed.ts";
import { Backlinks, Button, Note, Players, PluginView, Reader, Spinner, Transcript, api, flush } from "../../../ui/embed.ts";

/**
 * An opened bookmark: the post or its archived article as the desktop draws it, its transcript and players, then the
 * note and the pages that cite it. The title, tags, archive, share and delete are the app's own bar and sheets.
 */
export function PostSurface({ id }: { id: string }) {
  const [b, setB] = useState<RenderedBookmark | null>();
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const [reloading, setReloading] = useState(false);
  const [failed, setFailed] = useState(false);
  const current = useRef(id);
  current.current = id;

  const load = () => {
    setFailed(false);
    return api("GET /api/bookmarks/:id", { id, query: { view: "detail" } }).then(
      (next) => current.current === id && setB(next),
      (e: Error) => {
        if (e.message.startsWith("Unknown bookmark")) return setB(null);
        // The app shows the error; this view offers Retry in place of a spinner that would never finish.
        if (current.current === id) setFailed(true);
        throw e;
      },
    );
  };
  useEffect(() => {
    exposed.flush = () => flush(`note:${id}`);
    void load();
    // Changed on another device: read again, quietly, since what is shown still stands if that fails.
    const changed = (e: Event) => {
      const { type, id: other } = (e as CustomEvent<{ type: string; id?: string }>).detail;
      if (type !== "bookmark" || other === id) load().catch(() => {});
    };
    addEventListener("bookmarkest:bookmark", changed);
    return () => removeEventListener("bookmarkest:bookmark", changed);
  }, [id]);

  // Transcript text that is selected gets "Clip to Page" in the app's edit menu, with the time its first line is said.
  useEffect(() => {
    const report = () => {
      const selection = getSelection();
      const text = selection?.toString().trim();
      const start = selection?.anchorNode && selection.getRangeAt(0).startContainer;
      const cue = text && start ? (start instanceof Element ? start : start.parentElement)?.closest<HTMLElement>("[data-cue-start]") : null;
      post(cue ? { type: "selection", text, seconds: Math.floor(Number(cue.dataset.cueStart)) } : { type: "selection" });
    };
    document.addEventListener("selectionchange", report);
    return () => document.removeEventListener("selectionchange", report);
  }, []);

  const saved = (next: Bookmark) => setB((prev) => (prev?.id === next.id ? { ...prev, ...next } : prev));
  const reload = (replies?: boolean) => {
    setReloading(true);
    return api("POST /api/bookmarks/:id/refresh", { id, body: { replies } })
      .then((next) => setB((prev) => (prev?.id === next.id ? next : prev)))
      .finally(() => setReloading(false));
  };

  if (b === null) return <p className="p-6 text-muted-foreground">This post was removed with its account.</p>;
  if (!b && failed)
    return (
      <div className="grid justify-items-center gap-3 p-6 pt-24 text-center">
        <p className="text-muted-foreground text-sm">This post didn't load.</p>
        <Button variant="secondary" size="compact" onClick={() => void load()}>
          Retry
        </Button>
      </div>
    );
  if (!b) return <Spinner className="m-auto mt-24 size-5 text-muted-foreground" />;
  // An uploaded file opens whole in Quick Look (the app takes the link): every page of a PDF, a zoomable picture, or a
  // document the post can only name. A PDF shows its first page here, since iOS draws one framed at full size and cut off.
  const file = b.plugin === "files" ? b.url : undefined;
  const meta = b.meta as { name?: string; type?: string };
  const pdf = file && meta.type === "application/pdf";
  const original = `${file}?name=${encodeURIComponent(meta.name ?? "")}`;
  return (
    <div data-surface="post" className="mx-auto grid w-full max-w-240 gap-8 px-5 pt-4 pb-[calc(3rem+env(safe-area-inset-bottom))]">
      <div className="grid min-w-0 content-start gap-6">
        {b.article ? (
          <Reader b={b} article={b.article} refreshing={reloading} onRefresh={() => void reload().catch((e: Error) => post({ type: "error", message: e.message, unreachable: false }))} />
        ) : (
          <PluginView bookmark={b} ref={setBody} mode="detail" playable className="min-w-0" onAction={(action) => reload(action === "replies")} />
        )}
        {pdf && (
          <a href={original}>
            <img src={file} alt="First page" className="w-full rounded-lg border" />
          </a>
        )}
        {file && (
          <Button variant="secondary" className="justify-self-start" render={<a href={original} />}>
            Open original
          </Button>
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
