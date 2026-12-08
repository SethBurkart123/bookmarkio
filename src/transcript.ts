import type { Item } from "./contracts";

export function transcriptCues(transcript: Item["transcript"] = []) {
  return transcript.flatMap(({ start, end, text }, i) => {
    if (!Number.isFinite(start) || start < 0 || !text.trim()) return [];
    const next = transcript[i + 1]?.start;
    const stop = end != null && Number.isFinite(end) && end > start ? end : next != null && next > start ? next : start + 5;
    return [{ start, end: stop, text }];
  });
}
