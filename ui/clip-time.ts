let pendingClip: { id: string; seconds: number } | undefined;

/** Timestamp links in exported Markdown still open the original. Inside a note, their adjacent citation identifies the local post. */
export function openClip(link: HTMLAnchorElement) {
  const id = link.previousElementSibling?.querySelector<HTMLElement>("[data-bookmark-ref]")?.dataset.bookmarkRef;
  const url = URL.parse(link.href);
  const time = url?.searchParams.get("t") ?? url?.hash.match(/^#t=(\d+)$/)?.[1];
  if (!id || !time || !/^\d+$/.test(time) || !/^\d+:\d{2}$/.test(link.textContent ?? "")) return false;
  pendingClip = { id, seconds: Number(time) };
  dispatchEvent(new Event("bookmarkest:seek-clip"));
  if (pendingClip) dispatchEvent(new CustomEvent("bookmarkest:open-post", { detail: id }));
  return true;
}

/** A clip time that arrived from another view (the iOS app opens a cited post in a view of its own). */
export function holdClipTime(id: string, seconds: number) {
  pendingClip = { id, seconds };
}

export function takeClipTime(id: string) {
  if (pendingClip?.id !== id) return;
  const { seconds } = pendingClip;
  pendingClip = undefined;
  return seconds;
}
