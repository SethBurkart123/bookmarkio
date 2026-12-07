import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { ChevronLeftIcon, ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { DialogBackdrop, DialogPortal, DialogViewport } from "@/components/ui/dialog";
import { api } from "./api";

const IMAGE_FILE = /\.(avif|gif|jpe?g|png|webp)$/i;

/** A post's picture, by the contract on Plugin.render: not an avatar, icon or emoji, not a video poster, not a link to a page. */
function viewable(img: HTMLImageElement) {
  if (img.matches(".avatar, [data-play] img") || img.width < 64) return false;
  const link = img.closest("a");
  return !link || IMAGE_FILE.test(URL.parse(link.href)?.pathname ?? "");
}

/** Saves an unsaved video ([data-play] in an opened post) and plays it in its place; a failure is shown on the poster. */
async function play(poster: HTMLElement, id: string) {
  if (poster.ariaBusy) return;
  poster.ariaBusy = "true";
  delete poster.dataset.error;
  try {
    const a = await api("POST /api/bookmarks/:id/media", { id, body: { index: Number(poster.dataset.play) } });
    const img = poster.querySelector("img");
    const video = Object.assign(document.createElement("video"), { src: `/media/${a.path}`, poster: img?.src ?? "", controls: true, autoplay: true });
    if (img) [video.width, video.height] = [img.width, img.height];
    poster.replaceWith(video);
  } catch (e) {
    poster.dataset.error = (e as Error).message;
  } finally {
    poster.ariaBusy = null;
  }
}

/** Post media for every plugin, from one delegated click handler: pictures open scaled up here, unsaved videos load and play on demand. */
export function MediaViewer() {
  const [shown, setShown] = useState<{ srcs: string[]; at: number; back: HTMLElement | null }>();

  useEffect(() => {
    const click = (e: MouseEvent) => {
      const target = e.target as Element;
      const body = target.closest?.<HTMLElement>(".plugin-body");
      if (!body || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // modified clicks keep the browser's new tab
      const poster = target.closest<HTMLElement>("[data-play]");
      const img = target.closest("img");
      if (poster) {
        if (!poster.dataset.play || !body.dataset.id) return; // a poster linking elsewhere, or a preview with nothing stored yet
        e.preventDefault();
        e.stopPropagation();
        void play(poster, body.dataset.id);
      } else if (img && viewable(img)) {
        e.preventDefault();
        e.stopPropagation(); // capture phase: the timeline row never sees it, so it does not open the post
        const imgs = [...body.querySelectorAll("img")].filter(viewable);
        setShown({ srcs: imgs.map((i) => i.currentSrc || i.src), at: imgs.indexOf(img), back: img.closest("a") ?? img.closest("[tabindex]") });
      }
    };
    document.addEventListener("click", click, true);
    return () => document.removeEventListener("click", click, true);
  }, []);

  const src = shown?.srcs[shown.at];
  const many = (shown?.srcs.length ?? 0) > 1;
  const go = (step: number) => setShown((s) => s && { ...s, at: (s.at + step + s.srcs.length) % s.srcs.length });
  const edge = "fixed top-1/2 size-10 -translate-y-1/2 rounded-full bg-black/50 text-white hover:bg-black/70";

  return (
    <DialogPrimitive.Root open={!!shown} onOpenChange={(open) => !open && setShown(undefined)}>
      <DialogPortal>
        <DialogBackdrop className="bg-black/85 backdrop-blur-none" />
        <DialogViewport className="grid-rows-1 place-items-center">
          <DialogPrimitive.Popup
            aria-label="Image"
            finalFocus={() => shown?.back ?? true}
            className="outline-none"
            onKeyDown={(e) => many && (e.key === "ArrowLeft" ? go(-1) : e.key === "ArrowRight" && go(1))}
          >
            <img src={src} alt="" className="max-h-[calc(100dvh-2rem)] max-w-[calc(100vw-2rem)] rounded-lg object-contain" />
            {many && (
              <>
                <Button size="icon" variant="ghost" aria-label="Previous image" className={`${edge} start-4`} onClick={() => go(-1)}>
                  <ChevronLeftIcon />
                </Button>
                <Button size="icon" variant="ghost" aria-label="Next image" className={`${edge} end-4`} onClick={() => go(1)}>
                  <ChevronRightIcon />
                </Button>
              </>
            )}
            <Button
              size="icon"
              variant="ghost"
              aria-label="Open original"
              className="fixed end-4 top-4 rounded-full bg-black/50 text-white hover:bg-black/70"
              render={<a href={src} target="_blank" rel="noreferrer" />}
            >
              <ExternalLinkIcon />
            </Button>
          </DialogPrimitive.Popup>
        </DialogViewport>
      </DialogPortal>
    </DialogPrimitive.Root>
  );
}
