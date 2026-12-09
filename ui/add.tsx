import { PluginMarkup } from "./plugin-markup";
import { FileIcon, FileTextIcon, ImageIcon, MusicIcon, PaperclipIcon, VideoIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Bookmark, RenderedBookmark } from "../src/contracts.ts";
import { api, bytes } from "./api.ts";
import { IconButton } from "./controls.tsx";
import { PlatformIcon } from "./filters.tsx";
import { Button } from "@/components/fluid/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/fluid/dialog";
import { ScrollArea } from "@/components/fluid/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/fluid/select";
import type { IconComponent } from "@/lib/icon-context";
import { Skeleton } from "@/components/ui/skeleton";

/** initial: a link to start with, one shared to the web app. */
type Props = { open: boolean; onOpenChange(open: boolean): void; onSaved(bookmark: Bookmark): void; initial?: string };
type Preview = { url: string; post?: RenderedBookmark & { claims?: Claim[]; needsAuthenticatedPreview?: boolean }; error?: string };
type Claim = { id: string; name: string; loginUrl?: string };

export const link = (text: string) => (/^https?:\/\/\S+$/.test(text) ? text : undefined);
// Made once per plugin, so the select's icon is not remounted on every render.
const icons: Record<string, IconComponent> = {};
const iconOf = (p: Claim) => (icons[p.id] ??= ({ className }) => <PlatformIcon plugin={p} className={className} />);
const VIDEO = /^https?:\/\/([^/]+\.)?(youtube\.com|youtu\.be|vimeo\.com|tiktok\.com)\//;
// The server words what it refuses ("That address is on your local network"); a failed fetch is only a code.
const plain = (e: Error) =>
  e instanceof TypeError || /\bE[A-Z]{4,}\b/.test(e.message) || /could not reach|unable to connect|fetch failed|timed? ?out/i.test(e.message)
    ? "Couldn't reach that page"
    : e.message;
export const fileIcon = (type: string) =>
  type.startsWith("image/") ? ImageIcon : type.startsWith("audio/") ? MusicIcon : type.startsWith("video/") ? VideoIcon : type === "application/pdf" || type.startsWith("text/") ? FileTextIcon : FileIcon;

/** POST /api/files through XHR, the one browser API that reports upload progress (0 to 1). */
export function upload(files: File[], onProgress: (done: number) => void) {
  return new Promise<Bookmark[]>((resolve, reject) => {
    const form = new FormData();
    for (const file of files) form.append("file", file);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/files");
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => (xhr.status < 300 ? resolve(xhr.response) : reject(new Error(xhr.response?.error ?? `Upload failed (${xhr.status})`)));
    xhr.onerror = () => reject(new Error("Upload failed"));
    xhr.send(form);
  });
}

/** Paste a link, see what it would be saved as, save it; or drop, paste or attach files. Tags and note are set afterwards in the reading pane, where the post opens. */
export function Add({ open, onOpenChange, onSaved, initial = "" }: Props) {
  const [text, setText] = useState(initial);
  const [preview, setPreview] = useState<Preview>();
  const [saving, setSaving] = useState(false);
  const [choice, setChoice] = useState<{ url: string; plugin: string }>(); // the claimant picked for this link
  const url = link(text.trim());
  const plugin = choice?.url === url ? choice?.plugin : undefined;
  const post = preview?.url === url ? preview?.post : undefined;
  const error = preview?.url === url ? preview?.error : undefined;
  const claims = post?.claims;
  const picked = claims?.find((c) => c.id === plugin) ?? claims?.[0];
  const [files, setFiles] = useState<File[]>([]);
  const [progress, setProgress] = useState<number>();
  const [failed, setFailed] = useState<string>();
  const picker = useRef<HTMLInputElement>(null);
  const session = useRef(0); // counts closings, so a save that lands after one leaves the next opening alone
  const thumbs = useMemo(() => files.map((f) => (f.type.startsWith("image/") ? URL.createObjectURL(f) : undefined)), [files]);
  useEffect(() => () => thumbs.forEach((t) => t && URL.revokeObjectURL(t)), [thumbs]);
  const take = (more: File[]) => {
    if (!more.length) return;
    setFiles((f) => [...f, ...more]);
    setFailed(undefined);
  };

  // A file dropped anywhere opens the dialog with it; text drags and drops into the notes editor are left alone.
  useEffect(() => {
    const carriesFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files") && !(e.target as Element).closest?.("[contenteditable]");
    const over = (e: DragEvent) => carriesFiles(e) && e.preventDefault();
    const drop = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      take([...e.dataTransfer!.files]);
      onOpenChange(true);
    };
    addEventListener("dragover", over);
    addEventListener("drop", drop);
    return () => {
      removeEventListener("dragover", over);
      removeEventListener("drop", drop);
    };
  }, [onOpenChange]);

  const pasted = useRef(!!initial); // a paste jumps by more than a keystroke and is not worth waiting for; typing waits until it pauses
  useEffect(() => {
    if (!url) return;
    let live = true; // only the newest link's answers are shown
    // The public page answers in about a second; the signed-in read replaces it if it lands within 20 s, and fails silently.
    const timer = setTimeout(async () => {
      let post: Preview["post"];
      try {
        post = await api("POST /api/bookmarks/preview", { body: { url, plugin, quick: true } });
        if (!live) return;
        setPreview({ url, post });
        if (!post.needsAuthenticatedPreview) return;
      } catch (e) {
        if (!live) return;
        setPreview({ url, error: plain(e as Error) });
      }
      // On failure or timeout the public preview stays, without its pending section.
      let deadline: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => { deadline = setTimeout(reject, 20_000); });
      const full = await Promise.race([api("POST /api/bookmarks/preview", { body: { url, plugin } }), late]).catch(() => post && { ...post, needsAuthenticatedPreview: undefined });
      clearTimeout(deadline);
      if (live && full) setPreview({ url, post: full });
    }, pasted.current ? 0 : 400);
    return () => {
      clearTimeout(timer);
      live = false;
    };
  }, [url, plugin]);

  const savedSuccessfully = useRef(false);
  const close = (next: boolean) => {
    savedSuccessfully.current = false;
    if (next) return onOpenChange(true);
    onOpenChange(false);
    session.current++;
    setSaving(false);
    setProgress(undefined);
    setText("");
    setPreview(undefined);
    setFiles([]);
    setFailed(undefined);
  };
  const save = async () => {
    if (saving || !(url || files.length)) return; // the preview is only a look; saving reads the link itself
    setSaving(true);
    const at = session.current;
    try {
      const saved = files.length ? (await upload(files, (done) => at === session.current && setProgress(done)))[0]! : await api("POST /api/bookmarks", { body: { url: url!, plugin } });
      if (at !== session.current) return;
      close(false);
      savedSuccessfully.current = true;
      onSaved(saved);
    } catch (e) {
      if (at !== session.current) return;
      setSaving(false);
      setProgress(undefined);
      if (files.length) setFailed((e as Error).message);
      else setPreview({ url: url!, error: plain(e as Error) });
    }
  };

  // The link bar stays put at the top of the box; what the link would be saved as grows below it.
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        finalFocus={() => !savedSuccessfully.current}
        data-add
        position="top"
        showCloseButton={false}
        className="top-[6dvh] flex max-w-2xl flex-col p-0"
        onPaste={(e) => {
          if (!e.clipboardData.files.length) return;
          e.preventDefault();
          take([...e.clipboardData.files]);
        }}
      >
        <DialogTitle className="sr-only">Add a link</DialogTitle>
        <div className="relative flex shrink-0 items-center gap-3 p-3 ps-5">
          {progress !== undefined && <span className="absolute inset-x-0 bottom-0 h-0.5 bg-primary transition-[width]" style={{ width: `${progress * 100}%` }} />}
          <input
            autoFocus
            value={text}
            onChange={(e) => {
              pasted.current = Math.abs(e.target.value.length - text.length) > 1;
              setText(e.target.value);
            }}
            onKeyDown={(e) => e.key === "Enter" && void save()}
            placeholder="Paste a link to add"
            aria-label="Link"
            className="h-9 min-w-0 flex-1 bg-transparent font-medium text-base outline-none placeholder:text-muted-foreground/72"
          />
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              take([...(e.target.files ?? [])]);
              e.target.value = ""; // so choosing the same file again still fires
            }}
          />
          <IconButton label="Attach files" variant="ghost" onClick={() => picker.current?.click()}>
            <PaperclipIcon />
          </IconButton>
          {url && claims && picked && (
            <Select size="compact" value={picked.id} onValueChange={(id) => setChoice({ url, plugin: id })}>
              <SelectTrigger variant="borderless" aria-label="Save with" icon={iconOf(picked)} className="w-auto min-w-0" />
              <SelectContent>
                {claims.map((c, i) => (
                  <SelectItem key={c.id} value={c.id} index={i} icon={iconOf(c)}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Button className="rounded-full" disabled={!url && !files.length} loading={saving} shortcut="↵" onClick={() => void save()}>
            Save
          </Button>
        </div>
        {(url || files.length > 0) && (
          <ScrollArea className="flex min-h-0 flex-col border-t">
            <div ref={hideBroken} className="p-5 pb-4">
              {files.length > 0 ? (
                <div className="flex flex-col gap-3">
                  {files.map((file, i) => {
                    const Icon = fileIcon(file.type);
                    return (
                      <div key={i} className="flex items-center gap-3">
                        {thumbs[i] ? (
                          <img src={thumbs[i]} alt="" className="size-10 rounded-lg object-cover" />
                        ) : (
                          <span className="flex size-10 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                            <Icon className="size-5" />
                          </span>
                        )}
                        <div className="min-w-0">
                          <p className="truncate font-medium text-sm">{file.name}</p>
                          <p className="text-muted-foreground text-xs tabular-nums">{bytes(file.size)}</p>
                        </div>
                      </div>
                    );
                  })}
                  {failed && <p className="text-destructive-foreground text-sm">{failed}</p>}
                </div>
              ) : error ? (
                <p className="text-destructive-foreground text-sm">{error}</p>
              ) : (
                <div className="reveal-swap">
                  {/* Shaped like a link card (site, title, description); only a video host gets the big media block. */}
                  <div className="flex flex-col gap-2.5" aria-busy aria-hidden>
                    <p className="truncate text-muted-foreground text-sm">{url!.split("/")[2]!.replace(/^www\./, "")}</p>
                    {VIDEO.test(url!) && <Skeleton className="aspect-video w-full rounded-xl" />}
                    <Skeleton className="h-5 w-11/12" />
                    <Skeleton className="h-5 w-2/3" />
                    <Skeleton className="mt-1 h-4 w-full" />
                    <Skeleton className="h-4 w-4/5" />
                  </div>
                  {post && (
                    <div className="flex flex-col gap-4">
                      <PluginMarkup data-plugin={post.plugin} data-view="detail" className="plugin-body" html={post.html} />
                      {post.needsAuthenticatedPreview && <Pending />}
                    </div>
                  )}
                </div>
              )}
            </div>
          </ScrollArea>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The part of a post still being read through the signed-in account, under what has already arrived. */
export function Pending() {
  return (
    <div className="reveal-items flex flex-col gap-2.5" aria-busy aria-label="Loading the rest of the post">
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-4/5" />
      <Skeleton className="h-4 w-2/3" />
    </div>
  );
}

/** Plugin HTML has no handlers, so an image that fails to load is removed here, with the wrappers it leaves empty. */
export function hideBroken(el: HTMLDivElement | null) {
  const onError = (e: Event) => {
    if (!(e.target instanceof HTMLImageElement)) return;
    let gone: Element = e.target;
    while (gone.parentElement && gone.parentElement !== el && gone.parentElement.childElementCount === 1 && !gone.parentElement.textContent?.trim()) gone = gone.parentElement;
    gone.remove();
  };
  el?.addEventListener("error", onError, true);
  return () => el?.removeEventListener("error", onError, true);
}
