import { ChevronLeftIcon, ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/fluid/button";
import { Dialog, DialogContent } from "@/components/fluid/dialog";
import { toastManager } from "@/components/ui/toast";
import { api } from "./api";

import { linksToImage } from "../src/contracts.ts";

/** A post's picture, by the contract on Plugin.render: not an avatar, icon or emoji, not a video poster, not a link to a page. */
function viewable(img: HTMLImageElement) {
  if (img.matches(".avatar, [data-play] img") || img.width < 64) return false;
  const link = img.closest("a");
  return !link || linksToImage(link.href);
}

/** Saves an unsaved video ([data-play] in an opened post) and plays it in its place; a failure is shown on the poster. */
async function play(poster: HTMLElement, body: HTMLElement) {
  if (poster.ariaBusy) return;
  poster.ariaBusy = "true";
  delete poster.dataset.error;
  try {
    const a = await api("POST /api/bookmarks/:id/media", { id: body.dataset.id!, body: { index: Number(poster.dataset.play) } });
    const img = poster.querySelector("img");
    const video = Object.assign(document.createElement("video"), { src: `/media/${a.path}`, poster: img?.src ?? "", controls: true, autoplay: true });
    video.style.aspectRatio = `${poster.offsetWidth} / ${poster.offsetHeight}`; // the poster's shape, not its picture's: a cropped thumbnail stays 16:9 rather than the 4:3 it was cut from
    poster.replaceWith(video);
    // Saving re-renders the post with the plugin's own <video> of that file: playback carries over to it.
    const carry = new MutationObserver(() => {
      const next = body.querySelector<HTMLVideoElement>(`video[src="${video.getAttribute("src")}"]`);
      if (!next || next === video) return;
      carry.disconnect();
      next.currentTime = video.currentTime;
      if (!video.paused) void next.play();
    });
    carry.observe(body, { childList: true });
    setTimeout(() => carry.disconnect(), 10_000);
  } catch (e) {
    poster.dataset.error = (e as Error).message;
  } finally {
    poster.ariaBusy = null;
  }
}

/** Post media for every plugin, from one delegated click handler: pictures open scaled up here, unsaved videos load and play on demand. */
export function MediaViewer() {
  const [shown, setShown] = useState<{ srcs: string[]; at: number }>();
  const back = useRef<HTMLElement>(null); // the picture's link, focused again on close

  useEffect(() => {
    const click = (e: MouseEvent) => {
      const target = e.target as Element;
      const body = target.closest?.<HTMLElement>(".plugin-body");
      if (!body || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // modified clicks keep the browser's new tab
      const copy = target.closest<HTMLElement>("[data-copy]");
      if (copy) return void navigator.clipboard.writeText(copy.dataset.copy!).then(() => toastManager.add({ type: "success", title: "Copied" }));
      const poster = target.closest<HTMLElement>("[data-play]");
      if (poster?.hasAttribute("data-managed")) return; // a poster PluginView draws itself, and plays through React
      const img = target.closest("img") ?? target.closest("button")?.querySelector("img"); // Enter on a picture button targets the button
      if (poster) {
        if (!poster.dataset.play || !body.dataset.id) return; // a poster linking elsewhere, or a preview with nothing stored yet
        e.preventDefault();
        e.stopPropagation();
        void play(poster, body);
      } else if (img && viewable(img)) {
        e.preventDefault();
        e.stopPropagation(); // capture phase: the timeline row never sees it, so it does not open the post
        const imgs = [...body.querySelectorAll("img")].filter(viewable);
        back.current = img.closest("a") ?? img.closest("button") ?? img.closest("[tabindex]");
        setShown({ srcs: imgs.map((i) => i.currentSrc || i.src), at: imgs.indexOf(img) });
      }
    };
    document.addEventListener("click", click, true);
    return () => document.removeEventListener("click", click, true);
  }, []);

  const src = shown?.srcs[shown.at];
  const many = (shown?.srcs.length ?? 0) > 1;
  const go = (step: number) => setShown((s) => s && { ...s, at: (s.at + step + s.srcs.length) % s.srcs.length });
  const edge = "absolute top-1/2 size-10 -translate-y-1/2 rounded-full bg-black/50 text-white hover:bg-black/70";

  return (
    <Dialog open={!!shown} onOpenChange={(open) => !open && setShown(undefined)}>
      {/* The panel fills the screen as the dark scrim (over the dialog's own dim), so the arrows sit at the screen's edges and a click beside the picture closes it. */}
      <DialogContent
        aria-label="Image"
        finalFocus={back}
        showCloseButton={false}
        className="inset-0 grid w-full max-w-none translate-x-0 translate-y-0 place-items-center rounded-none border-0 bg-black/78 p-4 shadow-none before:hidden"
        onClick={(e) => e.target === e.currentTarget && setShown(undefined)}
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
          className="absolute end-4 top-4 rounded-full bg-black/50 text-white hover:bg-black/70"
          render={<a href={src} target="_blank" rel="noreferrer" />}
        >
          <ExternalLinkIcon />
        </Button>
      </DialogContent>
    </Dialog>
  );
}
