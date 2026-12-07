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
