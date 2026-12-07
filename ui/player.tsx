import { useContainer, useHotkey, useMediaAttach } from "@videojs/react";
import { usePlayer, VideoPlayer, VideoSkin } from "@videojs/react/video";
import { useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { Moment } from "../src/contracts.ts";

let ids = 0;

/**
 * Turns the post's <video controls> into players as the plugin's HTML puts them there, keeping each element so a playing
 * video carries on. The first is the one a search matches, so it gets the moments.
 */
export function Players({ body, moments }: { body: HTMLElement | null; moments?: Moment[] }) {
  const [videos, setVideos] = useState<{ video: HTMLVideoElement; host: HTMLElement; id: number }[]>([]);
  useEffect(() => {
    if (!body) return;
    const adopt = () => {
      const found = [...body.querySelectorAll<HTMLVideoElement>("video[controls]")].map((video) => {
        video.controls = false; // also marks it adopted
        const host = document.createElement("div");
        host.style.display = "contents";
        video.replaceWith(host);
        host.append(video); // back in the same task, so a playing video doesn't pause
        return { video, host, id: ids++ };
      });
      setVideos((prev) => {
        const kept = prev.filter((v) => v.host.isConnected);
        return found.length || kept.length < prev.length ? [...kept, ...found] : prev;
      });
    };
    adopt();
    const watch = new MutationObserver(adopt);
    watch.observe(body, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [body]);

  return videos.map(({ video, host, id }, i) =>
    createPortal(
      <VideoPlayer>
        <VideoSkin>
          <Moments video={video} moments={i === 0 ? moments : undefined} />
        </VideoSkin>
      </VideoPlayer>,
      host,
      id,
    ),
  );
}

/** Puts the adopted video in the stock skin, and lays a search's moments over it: amber bands, a start at the best one, Shift+N/P between them. */
function Moments({ video, moments = [] }: { video: HTMLVideoElement; moments?: Moment[] }) {
  const container = useContainer();
  const attach = useMediaAttach();
  const store = usePlayer();
  const duration = usePlayer((s) => s.duration);

  useLayoutEffect(() => {
    if (!container) return;
    container.prepend(video);
    attach?.(video);
    return () => attach?.(null);
  }, [container, video]);
  // A carried-over video keeps its place; a fresh one starts at the best match, whenever the search's moments arrive.
  useEffect(() => {
    if (moments.length && !video.currentTime) video.currentTime = moments[0]!.start;
  }, [video, moments]);

  // Video.js counts a paused video at 0:00 as not started; index.css keeps a played one looking started.
  useEffect(() => {
    if (!container) return;
    const mark = () => container.setAttribute("data-played", "");
    if (video.played.length) mark();
    video.addEventListener("play", mark, { once: true });
    return () => video.removeEventListener("play", mark);
  }, [video, container]);
  useStoryboard(video, container);

  const ordered = moments.toSorted((a, b) => a.start - b.start);
  const jump = (step: 1 | -1) => {
    const t = video.currentTime;
    const to = step > 0 ? ordered.find((m) => m.start > t + 0.5) : ordered.findLast((m) => m.start < t - 1);
    if (to) void store.seek(to.start);
  };
  useHotkey({ keys: "Shift+N", onActivate: () => jump(1), disabled: !ordered.length });
  useHotkey({ keys: "Shift+P", onActivate: () => jump(-1), disabled: !ordered.length });

  // shortcut: the packaged skin has no markers slot, so the bands go into its track by class name; the version is pinned.
  const track = duration && moments.length ? container?.querySelector(".media-time-slider .media-slider-track") : null;
  if (!track) return null;
  const percent = (t: number) => `${(t / duration) * 100}%`;
  // Click-through, so hovering a band still previews and clicking it seeks there.
  return createPortal(
    moments.map((m) => (
      <span key={m.start} className="pointer-events-none absolute inset-y-0 min-w-1 rounded-full bg-warning" style={{ left: percent(m.start), width: percent(m.end - m.start) }} />
    )),
    track,
  );
}

/** On the first hover of the timeline, a hidden copy of the video seeks every 2 s (100 frames at most) into one sprite, which the skin previews. */
function useStoryboard(video: HTMLVideoElement, container: HTMLElement | null) {
  const store = usePlayer();
  useEffect(() => {
    if (!container) return;
    const copy = document.createElement("video");
    const on = (type: string) => new Promise((done) => copy.addEventListener(type, done, { once: true }));
    let sprite = "";
    const build = async (e: PointerEvent) => {
      if (!(e.target as Element).closest(".media-time-slider")) return;
      container.removeEventListener("pointerover", build);
      copy.muted = true;
      copy.src = video.currentSrc;
      await on("loadedmetadata");
      const { duration, videoWidth, videoHeight } = copy;
      if (!Number.isFinite(duration)) return; // a live stream has no end to spread frames over
      const n = Math.min(100, Math.ceil(duration / 2));
      const [w, h, step] = [160, Math.round((160 * videoHeight) / videoWidth), duration / n];
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [w * 10, h * Math.ceil(n / 10)];
      const tile = (i: number) => [(i % 10) * w, Math.floor(i / 10) * h] as const;
      for (let i = 0; i < n && copy.src; i++) {
        copy.currentTime = i * step;
        await on("seeked");
        canvas.getContext("2d")!.drawImage(copy, ...tile(i), w, h);
      }
      // A cross-origin video taints the canvas, and toBlob throws: no preview then.
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done)).catch(() => null);
      if (!blob || !copy.src) return;
      sprite = URL.createObjectURL(blob);
      const cues = Array.from({ length: n }, (_, i) => ({ startTime: i * step, endTime: (i + 1) * step, text: `${sprite}#xywh=${tile(i)},${w},${h}` }));
      store.addTextTrack({ kind: "metadata", label: "thumbnails", cues });
    };
    container.addEventListener("pointerover", build);
    return () => {
      container.removeEventListener("pointerover", build);
      copy.removeAttribute("src"); // also stops a build underway
      copy.load();
      URL.revokeObjectURL(sprite);
    };
  }, [video, container]);
}
