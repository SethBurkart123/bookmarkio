import {
  Container,
  Controls,
  defineTextTrack,
  FullscreenButton,
  Hotkey,
  MuteButton,
  PiPButton,
  PlayButton,
  PlaybackRateButton,
  Time,
  TimeSlider,
  useCreateTextTrack,
  useHotkey,
  useMediaAttach,
  VolumeSlider,
} from "@videojs/react";
import { usePlayer, VideoPlayer } from "@videojs/react/video";
import { MaximizeIcon, MinimizeIcon, PauseIcon, PictureInPicture2Icon, PlayIcon, SkipBackIcon, SkipForwardIcon, Volume2Icon, VolumeXIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Moment } from "../src/contracts.ts";

const sections = defineTextTrack({ kind: "metadata", label: "moments" });
const BUTTON = "grid size-9 shrink-0 cursor-pointer place-items-center rounded-full outline-none transition-colors duration-80 hover:bg-white/12 focus-visible:ring-2 focus-visible:ring-white [&_svg]:size-5";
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
        <Skin video={video} moments={i === 0 ? moments : undefined} />
      </VideoPlayer>,
      host,
      id,
    ),
  );
}

/** YouTube's layout: a thin timeline that thickens on hover over one row of controls, on a fade that hides when idle. */
function Skin({ video, moments }: { video: HTMLVideoElement; moments?: Moment[] }) {
  const container = useRef<HTMLDivElement>(null);
  const attach = useMediaAttach();
  const store = usePlayer();
  const cues = useMemo(() => moments?.map((m) => ({ startTime: m.start, endTime: m.end })), [moments]);
  useCreateTextTrack(sections, { cues });

  useLayoutEffect(() => {
    container.current!.prepend(video);
    attach?.(video);
    return () => attach?.(null);
  }, [video]);
  // A carried-over video keeps its place; a fresh one starts at the best match, whenever the search's moments arrive.
  useEffect(() => {
    if (moments?.length && !video.currentTime) video.currentTime = moments[0]!.start;
  }, [video, moments]);

  const ordered = moments?.toSorted((a, b) => a.start - b.start) ?? [];
  const jump = (step: 1 | -1) => {
    const t = video.currentTime;
    const to = step > 0 ? ordered.find((m) => m.start > t + 0.5) : ordered.findLast((m) => m.start < t - 1);
    if (to) void store.seek(to.start);
  };
  useHotkey({ keys: "Shift+N", onActivate: () => jump(1), disabled: !ordered.length });
  useHotkey({ keys: "Shift+P", onActivate: () => jump(-1), disabled: !ordered.length });

  return (
    <Container ref={container} className="relative h-full overflow-hidden rounded-xl bg-black text-white outline-none">
      <Controls.Root>
        <Controls.Content className="absolute inset-x-0 bottom-0 bg-linear-to-t from-black/72 to-transparent px-3 pt-8 transition-opacity duration-200 ease-out not-data-visible:not-has-focus-visible:opacity-0">
          <TimeSlider.Root className="group/bar relative flex h-3 cursor-pointer items-center">
            <TimeSlider.Track className="relative h-0.75 w-full bg-white/24 transition-[height] duration-150 ease-out group-hover/bar:h-1.25 group-data-dragging/bar:h-1.25">
              <TimeSlider.Buffer className="absolute inset-y-0 start-0 w-(--media-slider-buffer) bg-white/40" />
              <TimeSlider.Fill className="absolute inset-y-0 start-0 w-(--media-slider-fill) bg-brand" />
            </TimeSlider.Track>
            <TimeSlider.Markers
              filter={sections}
              renderMarker={(props, m) => (
                <div
                  {...props}
                  aria-hidden
                  // The whole bar's height takes the click; the band is the track's.
                  className="absolute inset-y-0 start-(--media-slider-marker-start) flex w-(--media-slider-marker-width) min-w-1 items-center"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    void store.seek(m.start);
                  }}
                >
                  <span className="h-0.75 w-full bg-warning transition-[height] duration-150 ease-out group-hover/bar:h-1.25" />
                </div>
              )}
            />
            <TimeSlider.Thumb className="pointer-events-none absolute start-(--media-slider-fill) size-3 -translate-x-1/2 scale-0 rounded-full bg-brand transition-transform duration-150 ease-out group-hover/bar:scale-100 group-data-dragging/bar:scale-100" />
          </TimeSlider.Root>

          <Controls.Group aria-label="Playback controls" className="flex h-11 items-center">
            <PlayButton className={BUTTON} render={(props, s) => <button {...props}>{s.paused ? <PlayIcon className="fill-current" /> : <PauseIcon className="fill-current" />}</button>} />
            {ordered.length > 0 && (
              <>
                <IconButton label="Previous section" onClick={() => jump(-1)}>
                  <SkipBackIcon className="fill-current" />
                </IconButton>
                <IconButton label="Next section" onClick={() => jump(1)}>
                  <SkipForwardIcon className="fill-current" />
                </IconButton>
              </>
            )}
            <div className="group/volume flex items-center">
              <MuteButton className={BUTTON} render={(props, s) => <button {...props}>{s.muted ? <VolumeXIcon /> : <Volume2Icon />}</button>} />
              <VolumeSlider.Root className="relative flex h-9 w-0 cursor-pointer items-center overflow-hidden transition-[width] duration-200 ease-out group-hover/volume:w-16 has-focus-visible:w-16">
                <VolumeSlider.Track className="relative mx-1.5 h-0.75 w-full rounded-full bg-white/24">
                  <VolumeSlider.Fill className="absolute inset-y-0 start-0 w-(--media-slider-fill) rounded-full bg-white" />
                  <VolumeSlider.Thumb className="absolute top-1/2 start-(--media-slider-fill) size-3 -translate-1/2 rounded-full bg-white" />
                </VolumeSlider.Track>
              </VolumeSlider.Root>
            </div>
            <Time.Group className="px-2 text-[13px] text-white/90 tabular-nums">
              <Time.Value type="current" /> / <Time.Value type="duration" />
            </Time.Group>
            <span className="ms-auto flex items-center">
              <PlaybackRateButton className={`${BUTTON} w-auto px-2 font-medium text-[13px] tabular-nums`} render={(props, s) => <button {...props}>{s.rate}×</button>} />
              <PiPButton className={BUTTON} render={(props) => <button {...props}><PictureInPicture2Icon /></button>} />
              <FullscreenButton className={BUTTON} render={(props, s) => <button {...props}>{s.fullscreen ? <MinimizeIcon /> : <MaximizeIcon />}</button>} />
            </span>
          </Controls.Group>
        </Controls.Content>
      </Controls.Root>

      <Hotkey keys="Space" action="togglePaused" />
      <Hotkey keys="k" action="togglePaused" />
      <Hotkey keys="m" action="toggleMuted" />
      <Hotkey keys="f" action="toggleFullscreen" />
      <Hotkey keys="ArrowLeft" action="seekStep" value={-5} />
      <Hotkey keys="ArrowRight" action="seekStep" value={5} />
    </Container>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick(): void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} className={BUTTON} onClick={onClick}>
      {children}
    </button>
  );
}
