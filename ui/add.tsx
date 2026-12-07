import { useEffect, useState } from "react";
import type { RenderedBookmark } from "../src/contracts.ts";
import { api } from "./api.ts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogPopup, DialogTitle } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";

type Props = { open: boolean; onOpenChange(open: boolean): void };
type Preview = { url: string; post?: RenderedBookmark; error?: string };

const link = (text: string) => (/^https?:\/\/\S+$/.test(text) ? text : undefined);
const VIDEO = /^https?:\/\/([^/]+\.)?(youtube\.com|youtu\.be|vimeo\.com|tiktok\.com)\//;
// The server words what it refuses ("That address is on your local network"); a failed fetch is only a code.
const plain = (e: Error) =>
  e instanceof TypeError || /\bE[A-Z]{4,}\b/.test(e.message) || /could not reach|unable to connect|fetch failed|timed? ?out/i.test(e.message)
    ? "Couldn't reach that page"
    : e.message;

/** Paste a link, see what it would be saved as, save it. Tags and note are set afterwards in the reading pane, where the post opens. */
export function Add({ open, onOpenChange }: Props) {
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [saving, setSaving] = useState(false);
  const url = link(text.trim());
  const post = preview?.url === url ? preview?.post : undefined;
  const error = preview?.url === url ? preview?.error : undefined;

  useEffect(() => {
    if (!url) return;
    let live = true; // only the newest link's answer is shown
    api("POST /api/bookmarks/preview", { body: { url } }).then(
      (post) => live && setPreview({ url, post }),
      (e: Error) => live && setPreview({ url, error: plain(e) }),
    );
    return () => void (live = false);
  }, [url]);

  const close = (next: boolean) => {
    if (next) return onOpenChange(true);
    onOpenChange(false);
    setText("");
    setPreview(undefined);
  };
  const save = async () => {
    if (!url || saving) return; // the preview is only a look; saving reads the link itself
    setSaving(true);
    try {
      const saved = await api("POST /api/bookmarks", { body: { url } });
      close(false);
      dispatchEvent(new CustomEvent("bookmarkest:open-post", { detail: saved.id }));
    } catch (e) {
      setPreview({ url, error: plain(e as Error) });
    } finally {
      setSaving(false);
    }
  };

  // The link bar stays put (index.css pins it to the bottom of a centred box); what the link would be saved as grows above it.
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogPopup data-add showCloseButton={false} className="max-w-2xl">
        <DialogTitle className="sr-only">Add a link</DialogTitle>
        {url && (
          <ScrollArea scrollFade className="h-auto min-h-0">
            <div ref={hideBroken} className="p-5 pb-4">
              {error ? (
                <p className="text-destructive-foreground text-sm">{error}</p>
              ) : post ? (
                <div data-view="detail" className="plugin-body" dangerouslySetInnerHTML={{ __html: post.html }} />
              ) : (
                // Shaped like a link card (site, title, description); only a video host gets the big media block.
                <div className="flex flex-col gap-2.5" aria-busy>
                  <Skeleton className="h-3.5 w-32" />
                  {VIDEO.test(url) && <Skeleton className="aspect-video w-full rounded-xl" />}
                  <Skeleton className="h-5 w-11/12" />
                  <Skeleton className="h-5 w-2/3" />
                  <Skeleton className="mt-1 h-4 w-full" />
                  <Skeleton className="h-4 w-4/5" />
                </div>
              )}
            </div>
          </ScrollArea>
        )}
        <div className="flex shrink-0 items-center gap-3 p-3 ps-5 not-first:border-t">
          <input
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && void save()}
            placeholder="Paste a link to add"
            aria-label="Link"
            className="h-9 min-w-0 flex-1 bg-transparent font-medium text-base outline-none placeholder:text-muted-foreground/72"
          />
          <Button className="rounded-full" disabled={!url} loading={saving} onClick={() => void save()}>
            Save
            <kbd className="text-xs opacity-64">↵</kbd>
          </Button>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

/** Plugin HTML has no handlers, so an image that fails to load is removed here, with the wrappers it leaves empty. */
function hideBroken(el: HTMLDivElement | null) {
  const onError = (e: Event) => {
    if (!(e.target instanceof HTMLImageElement)) return;
    let gone: Element = e.target;
    while (gone.parentElement && gone.parentElement !== el && gone.parentElement.childElementCount === 1 && !gone.parentElement.textContent?.trim()) gone = gone.parentElement;
    gone.remove();
  };
  el?.addEventListener("error", onError, true);
  return () => el?.removeEventListener("error", onError, true);
}
