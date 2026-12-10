import { useContainer, useHotkey, useMediaAttach } from "@videojs/react";
import { usePlayer, VideoPlayer, VideoSkin } from "@videojs/react/video";
import { useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { Item, Moment } from "../src/contracts.ts";
import { transcriptCues } from "../src/transcript";

let ids = 0;

/**
 * Turns the post's <video controls> into players as the plugin's HTML puts them there, keeping each element so a playing
 * video carries on. The first is the one a search matches and the transcript speaks, so it gets the moments and captions.
 */
export function Players({ body, moments, transcript }: { body: HTMLElement | null; moments?: Moment[]; transcript?: Item["transcript"] }) {
  const [videos, setVideos] = useState<{ video: HTMLVideoElement; host: HTMLElement; id: number }[]>([]);
  useEffect(() => {
    if (!body) return;
    let adopted: typeof videos = [];
    const adopt = () => {
      const kept = adopted.filter((v) => body.contains(v.host));
      const found = [...body.querySelectorAll<HTMLVideoElement>("video[controls]")].map((video) => {
        const existing = adopted.find((v) => !v.host.isConnected && v.video.src === video.src);
        if (existing) {
          video.replaceWith(existing.host);
          return existing;
        }
        video.controls = false; // also marks it adopted
        const host = document.createElement("div");
        host.style.display = "contents";
        video.replaceWith(host);
        host.append(video); // back in the same task, so a playing video doesn't pause
        return { video, host, id: ids++ };
      });
      if (found.length || kept.length !== adopted.length) {
        adopted = [...kept, ...found];
        setVideos(adopted);
      }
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
          <Moments video={video} moments={i === 0 ? moments : undefined} transcript={i === 0 ? transcript : undefined} />
        </VideoSkin>
      </VideoPlayer>,
      host,
      id,
    ),
  );
}

/** Puts the adopted video in the stock skin, and lays a search's moments over it: amber bands, a start at the best one, Shift+N/P between them. */
function Moments({ video, moments = [], transcript = [] }: { video: HTMLVideoElement; moments?: Moment[]; transcript?: Item["transcript"] }) {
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
  // A portrait video makes a portrait player, not a landscape box with bars either side (index.css reads the width).
  useEffect(() => {
    if (!container) return;
    const fit = () => video.videoWidth && container.style.setProperty("--player-width", `${(70 * video.videoWidth) / video.videoHeight}vh`);
    fit();
    video.addEventListener("loadedmetadata", fit);
    return () => video.removeEventListener("loadedmetadata", fit);
  }, [video, container]);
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

  // The transcript as a captions track, off until the skin's captions button turns it on. A <track> with a src, as
  // store.addTextTrack's src-less copy errors and neither Chromium nor WebKit then shows its cues. Keyed on the length,
  // so a re-read of the same post (a tag edit) keeps the track and whether it shows.
  useEffect(() => {
    if (!transcript.length) return;
    const at = (s: number) => new Date(s * 1000).toISOString().slice(11, 23);
    const cues = transcriptCues(transcript).map(c => `${at(c.start)} --> ${at(c.end)}\n` +
      c.text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replace(/\n{2,}/g, "\n")); // a blank line would end the cue
    const vtt = URL.createObjectURL(new Blob([`WEBVTT\n\n${cues.join("\n\n")}`], { type: "text/vtt" }));
    const track = Object.assign(document.createElement("track"), { kind: "captions", label: "Transcript", src: vtt });
    video.append(track);
    return () => {
      track.remove();
      URL.revokeObjectURL(vtt);
    };
  }, [video, transcript.length]);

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
