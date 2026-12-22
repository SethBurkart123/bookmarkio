import { CheckIcon, CopyIcon, Settings2Icon } from "lucide-react";
import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ElementType, type KeyboardEvent, type MouseEvent, type ReactNode, type RefCallback } from "react";
import {
  ICONS,
  mediaSrc,
  type ActionItem,
  type Attachment,
  type ChipItem,
  type FactItem,
  type IconName,
  type MediaItem,
  type MetricItem,
  type RenderedBookmark,
  type SerializedBlock,
  type SerializedCommentNode,
  type SerializedView,
  type TextRun,
} from "../src/contracts.ts";
import { api } from "./api.ts";
import { SwapIcon } from "./controls.tsx";
import { DropdownContent, DropdownMenu, DropdownTrigger } from "@/components/fluid/dropdown";
import { MenuItem } from "@/components/fluid/menu-item";
import { toastManager } from "@/components/ui/toast";
import { cn } from "@/lib/utils";

/**
 * A plugin's post as native React: every block of a semantic View (src/view.ts) drawn with the app's own tokens. It writes the
 * same class names as the server's view-html.ts, so style.css styles both. Plugin-authored `custom` blocks (and a post with no
 * View, only HTML) are mounted as sanitized HTML inside the plugin's scope; the delegated handlers below keep their
 * `button[data-action]`, `.thread-toggle`, `[data-copy]` and `[data-play]` working there.
 */

export type ViewMode = "card" | "detail";
type Failure = { message: string; fix?: { label: string; run(): void } };
type Download = { busy?: boolean; error?: string; saved?: Attachment };
type ActionError = Error & { status?: number };

export type PluginViewProps = Omit<ComponentProps<"div">, "ref" | "children" | "dangerouslySetInnerHTML"> & {
  bookmark: Pick<RenderedBookmark, "id" | "plugin" | "attachments"> & Partial<Pick<RenderedBookmark, "view">>;
  /** Defaults to bookmark.view. */
  view?: SerializedView;
  /** Optional raw HTML fallback when rendering without a view. */
  html?: string;
  mode: ViewMode;
  /** The post is saved here, so an unsaved video can be downloaded and played in place (the opened post). */
  playable?: boolean;
  /** Runs an `actions` block's refresh / replies button; the button spins until it settles and shows why it failed. */
  onAction?(action: "refresh" | "replies"): Promise<unknown>;
  /** Words an action's failure; may offer a fix (a sign-in) beside it. */
  describeError?(error: ActionError): Failure;
  ref?: RefCallback<HTMLDivElement>;
};

type Context = {
  bookmark: PluginViewProps["bookmark"];
  mode: ViewMode;
  playable: boolean;
  downloads: Record<number, Download>;
  download(index: number, height?: number): void;
  onAction?: PluginViewProps["onAction"];
  describe?: PluginViewProps["describeError"];
};
const ViewContext = createContext<Context | null>(null);
const useView = () => useContext(ViewContext)!;

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat();
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const moment = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

const SHOWN = [8, 3, 3]; // comments a list shows at first, by depth; deeper branches start folded
const MORE = 10; // comments each "more" reveals

// ---------------------------------------------------------------------------------------------------------------------------
// Helpers

function formatSize(n: number) {
  return n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(1)} MB`;
}

/** Links a plugin supplies are web, mail or phone links, or paths on this server; anything else (javascript:) is dropped. */
function safeHref(url?: string): string | undefined {
  if (!url) return undefined;
  if (url.startsWith("/") && !url.startsWith("//")) return url;
  const parsed = URL.parse(url);
  return parsed && ["https:", "http:", "mailto:", "tel:"].includes(parsed.protocol) ? parsed.href : undefined;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const hex = (c?: string) => (c && /^[0-9a-f]{6}$/i.test(c) ? `#${c}` : undefined);
const tone = (t?: string) => (t && t !== "default" ? `bmk-tone-${t}` : undefined);
const initial = (name: string) => [...name.trim()][0] ?? "";

const BLOCKED = "script, object, embed, link, meta, base, frame, frameset, applet";
const SCRIPTABLE = /^(javascript|vbscript|data:text\/html)/i;

/** Plugin markup with what can run script taken out: elements, event-handler attributes and script URLs. Parsed inertly in a template. */
export function sanitize(markup: string, frames = false) {
  if (!markup) return "";
  const template = document.createElement("template");
  template.innerHTML = markup;
  for (const el of template.content.querySelectorAll(frames ? BLOCKED : `${BLOCKED}, iframe`)) el.remove();
  for (const el of template.content.querySelectorAll("*")) {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on")) el.removeAttribute(attr.name);
      else if (/^(href|src|xlink:href|action|formaction|poster)$/.test(name) && SCRIPTABLE.test(attr.value.replace(/[\u0000-\u0020]/g, ""))) el.removeAttribute(attr.name);
    }
  }
  return template.innerHTML;
}

/** Whether a view ends in its counts line, which is where a row's action buttons sit; anything else needs a line made for them. */
export function endsWithMetrics(view?: SerializedView) {
  return view?.blocks.at(-1)?.kind === "metrics";
}

const onlyCustom = (view?: SerializedView) => (view && view.blocks.length === 1 && !view.layout && view.blocks[0]!.kind === "custom" ? view.blocks[0].html : undefined);

// ---------------------------------------------------------------------------------------------------------------------------
// The root

export function PluginView({ bookmark, view = bookmark.view, html = "", mode, playable = false, onAction, describeError, ref, className, onClick, ...props }: PluginViewProps) {
  const [downloads, setDownloads] = useState<{ id: string; items: Record<number, Download> }>({ id: bookmark.id, items: {} });
  const items = downloads.id === bookmark.id ? downloads.items : {};
  const patch = (index: number, next: Download) => setDownloads((d) => ({ id: bookmark.id, items: { ...(d.id === bookmark.id ? d.items : {}), [index]: next } }));

  // No height: the default save, failing on its poster. A chosen height keeps what plays now and fails in a toast.
  const download = (index: number, height?: number) => {
    const before = items[index];
    if (before?.busy) return;
    patch(index, { ...before, busy: true, error: undefined });
    api("POST /api/bookmarks/:id/media", { id: bookmark.id, body: { index, height } }).then(
      (saved) => patch(index, { saved }),
      (e: Error) => {
        if (height === undefined) return patch(index, { error: e.message });
        patch(index, { ...before, busy: false });
        toastManager.add({ type: "error", title: height ? `Couldn’t download ${height}p` : "Couldn’t switch to the saved copy", description: e.message });
      },
    );
  };

  // A plugin whose whole post is one custom block is just its HTML: no frame of ours around it.
  const markup = view ? onlyCustom(view) : html;
  const raw = markup !== undefined;
  const sanitized = useMemo(() => (raw ? sanitize(markup, true) : ""), [raw, markup]);

  const inRaw = (el: Element) => raw || !!el.closest("[data-custom]");
  const delegate = (e: MouseEvent<HTMLDivElement>) => {
    const target = e.target as Element;
    const toggle = target.closest<HTMLButtonElement>("button.thread-toggle");
    const list = toggle?.nextElementSibling;
    if (toggle && inRaw(toggle) && list instanceof HTMLElement && list.classList.contains("thread-list")) {
      list.hidden = !list.hidden;
      toggle.setAttribute("aria-expanded", String(!list.hidden));
      if (toggle.parentElement?.classList.contains("thread-more")) {
        toggle.hidden = true;
        list.querySelector<HTMLElement>("a, button")?.focus();
      }
    }
    const button = target.closest<HTMLButtonElement>("button[data-action]");
    const action = button?.dataset.action;
    if (button && inRaw(button) && onAction && (action === "refresh" || action === "replies")) runDom(button, action, onAction, describeError);
    onClick?.(e);
  };

  const context: Context = { bookmark, mode, playable, downloads: items, download, onAction, describe: describeError };
  const common = { ...props, ref, "data-plugin": bookmark.plugin, "data-view": mode, "data-id": playable ? bookmark.id : undefined, className: cn("plugin-body", className), onClick: delegate };
  if (raw) return <div {...common} dangerouslySetInnerHTML={{ __html: sanitized }} />;
  return (
    <ViewContext value={context}>
      <div {...common}>
        <ViewBody view={view!} />
      </div>
    </ViewContext>
  );
}

/** A plugin's own <button data-action> in custom HTML is not React's: busy, and its failure, are shown by changing the DOM in place. */
function runDom(button: HTMLButtonElement, action: "refresh" | "replies", run: NonNullable<PluginViewProps["onAction"]>, describe: PluginViewProps["describeError"]) {
  if (button.nextElementSibling?.classList.contains("action-failure")) button.nextElementSibling.remove();
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  run(action).catch((err: ActionError) => {
    button.disabled = false;
    button.removeAttribute("aria-busy");
    const failure = describe?.(err) ?? { message: err.message };
    const note = document.createElement("span");
    note.className = "action-failure";
    note.setAttribute("role", "alert");
    note.textContent = failure.message;
    if (failure.fix) {
      const fix = document.createElement("button");
      fix.type = "button";
      fix.textContent = failure.fix.label;
      fix.onclick = failure.fix.run;
      note.append(fix);
    }
    button.after(note);
  });
}

function ViewBody({ view }: { view: SerializedView }) {
  return (
    <article className={cn("bmk-view", view.layout === "media-aside" && "bmk-media-aside")}>
      {view.blocks.map((block, i) => (
        <Block key={i} block={block} />
      ))}
    </article>
  );
}

// ---------------------------------------------------------------------------------------------------------------------------
// Small parts

export function Icon({ name, label, className }: { name: IconName; label?: string; className?: string }) {
  return (
    <svg className={cn("icon", className)} viewBox="0 0 24 24" role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      {ICONS[name].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

function Verified() {
  return (
    <svg className="verified" viewBox="0 0 24 24" role="img" aria-label="Verified">
      <path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z" />
      <path d="m8.5 12.25 2.5 2.5 4.75-5" />
    </svg>
  );
}

function Dot({ color }: { color?: string }) {
  const fill = hex(color);
  return fill ? (
    <svg className="bmk-dot" viewBox="0 0 10 10" aria-hidden="true">
      <circle cx="5" cy="5" r="4.5" fill={fill} />
    </svg>
  ) : null;
}

/** A picture that leaves no broken icon behind when it fails to load. */
function Img({ className, alt = "", ...props }: ComponentProps<"img">) {
  const [failed, setFailed] = useState<string>();
  if (failed !== undefined && failed === props.src) return null;
  return <img loading="lazy" {...props} alt={alt} className={className} onError={() => setFailed(props.src ?? "")} />;
}

/** A face, or the name's first letter in a disc when there is none or it fails. */
function Avatar({ src, name, size, className }: { src?: string; name: string; size: number; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) return <img className={className} src={src} alt="" width={size} height={size} loading="lazy" onError={() => setFailed(true)} />;
  return (
    <span className={className} aria-hidden="true">
      {initial(name)}
    </span>
  );
}

function Time({ iso }: { iso: string }) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return <time className="meta">{iso}</time>;
  return (
    <time className="meta" dateTime={iso} title={moment.format(ms)}>
      {day.format(ms)}
    </time>
  );
}

function Link({ href, children, ...props }: Omit<ComponentProps<"a">, "href"> & { href?: string }) {
  const safe = safeHref(href);
  return safe ? (
    <a {...props} href={safe}>
      {children}
    </a>
  ) : (
    <>{children}</>
  );
}

function Runs({ content }: { content: string | TextRun[] }) {
  if (typeof content === "string") return <>{content}</>;
  return (
    <>
      {content.map((run, i) => {
        if (typeof run === "string") return <Fragment key={i}>{run}</Fragment>;
        let inner: ReactNode = run.text;
        if (run.code) inner = <code>{inner}</code>;
        if (run.bold) inner = <b>{inner}</b>;
        if (run.italic) inner = <em>{inner}</em>;
        const href = safeHref(run.url);
        if (href) inner = <a href={href}>{inner}</a>;
        else if (run.tone === "muted") inner = <span className="meta">{inner}</span>;
        else if (run.tone === "accent") inner = <span className="bmk-accent">{inner}</span>;
        return <Fragment key={i}>{inner}</Fragment>;
      })}
    </>
  );
}

/** Copies on click and says so: the glyph swaps to a tick for a moment. */
function CopyButton({ value, label = "Copy", className, children }: { value: string; label?: string; className?: string; children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const copy = () =>
    navigator.clipboard.writeText(value).then(
      () => {
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 1500);
      },
      () => void toastManager.add({ type: "error", title: "Couldn’t copy" }),
    );
  return (
    <button type="button" className={className} aria-label={children ? undefined : label} title={children ? undefined : label} onClick={copy}>
      <SwapIcon from={CopyIcon} to={CheckIcon} copied={copied} />
      {children && <span>{copied ? "Copied" : children}</span>}
    </button>
  );
}

/** A video the page's player skin may take over (player.tsx adopts every `video[controls]` and moves it), so React must not manage its element. */
function VideoSlot({ src, poster, width, height, loop, muted, autoPlay, renditions, className, style }: { src: string; poster?: string; width?: number; height?: number; loop?: boolean; muted?: boolean; autoPlay?: boolean; renditions?: Renditions; className?: string; style?: React.CSSProperties }) {
  const slot = useRef<HTMLDivElement>(null);
  const markup = useMemo(() => {
    // A new source in a slot already playing (another quality) carries on from that one's time, playing or paused.
    const was = slot.current?.querySelector("video");
    const at = was?.currentTime ? `#t=${was.currentTime}` : "";
    const play = was ? !was.paused : autoPlay;
    return `<video src="${esc(src + at)}"${poster ? ` poster="${esc(poster)}"` : ""}${width ? ` width="${width}"` : ""}${height ? ` height="${height}"` : ""} controls playsinline preload="metadata"${loop ? " loop" : ""}${muted ? " muted" : ""}${play ? " autoplay" : ""}></video>`;
  }, [src, poster, width, height, loop, muted, autoPlay]);
  // On the element before the skin adopts it (a microtask later), so Video.js's quality feature finds them when it attaches.
  useLayoutEffect(() => {
    const video = slot.current?.querySelector("video");
    if (video && renditions) Object.assign(video, { videoRenditions: renditions });
  }, [markup, renditions]);
  return <div ref={slot} className={cn("bmk-video", className)} style={style} dangerouslySetInnerHTML={{ __html: markup }} />;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Blocks

function Block({ block }: { block: SerializedBlock }) {
  const { mode } = useView();
  switch (block.kind) {
    case "custom":
      return <RawBlock html={block.html} />;
    case "context": {
      return (
        <p className="bmk-context meta">
          {block.icon && <Icon name={block.icon} />}
          {safeHref(block.url) ? <Link href={block.url}>{block.text}</Link> : <span dir="auto">{block.text}</span>}
        </p>
      );
    }
    case "header":
      return <HeaderBlock block={block} />;
    case "title": {
      const href = safeHref(block.url);
      return (
        <h3 className={cn("bmk-title", block.tone === "muted" && "bmk-tone-muted")} dir="auto">
          {href && mode === "detail" ? <a href={href}>{block.text}</a> : block.text}
          {block.suffix && (safeHref(block.suffixUrl) ? (
            <>
              {" "}
              <a className="bmk-title-suffix" href={safeHref(block.suffixUrl)}>
                {block.suffix}
              </a>
            </>
          ) : (
            <>
              {" "}
              <small className="bmk-title-suffix">{block.suffix}</small>
            </>
          ))}
          {block.chips?.map((c, i) => (
            <Fragment key={i}>
              {" "}
              <span className="bmk-chip">{c.label}</span>
            </Fragment>
          ))}
        </h3>
      );
    }
    case "text":
      return (
        <p
          className={cn("text", block.tone === "muted" && "meta", block.italic && "bmk-italic", block.clamp && mode === "card" && `bmk-clamp-${Math.min(block.clamp, 8)}`)}
          dir="auto"
          lang={block.lang}
        >
          <Runs content={block.content} />
        </p>
      );
    case "article":
      return <ArticleBlock html={block.html} />;
    case "code":
      return <CodeBlock block={block} />;
    case "chips":
      return block.items.length ? (
        <div className={cn("bmk-chips", block.singleLine && "bmk-chips-line")}>
          {block.items.map((c, i) => (
            <Chip key={i} chip={c} />
          ))}
        </div>
      ) : null;
    case "media":
      return <MediaBlock block={block} />;
    case "link-card": {
      const href = safeHref(block.url);
      const inner = (
        <>
          {block.image && <Img src={block.image} />}
          <span className="bmk-link-card-body">
            {block.domain && <span className="meta">{block.domain}</span>}
            <b dir="auto">{block.title}</b>
            {block.description && (
              <span className="meta" dir="auto">
                {block.description}
              </span>
            )}
          </span>
        </>
      );
      const cls = cn("bmk-link-card", block.compact && "bmk-link-card-compact");
      return href ? (
        <a className={cls} href={href}>
          {inner}
        </a>
      ) : (
        <div className={cls}>{inner}</div>
      );
    }
    case "quote": {
      const head = block.view.blocks[0];
      const href = mode === "detail" && head?.kind === "header" ? safeHref(head.timeUrl) : undefined;
      // Bare card area opens the quoted post; its own links, media, controls and text selections keep their behavior. Keyboard users have the timestamp link.
      const open = (e: MouseEvent) => {
        const control = (e.target as Element).closest("a, button, input, video, img, [tabindex], [role=button]");
        if (e.currentTarget.contains(control) || getSelection()?.toString()) return;
        window.open(href, "_blank", "noreferrer");
      };
      return (
        <div className={cn("quote", href && "cursor-pointer")} onClick={href ? open : undefined}>
          <ViewBody view={block.view} />
        </div>
      );
    }
    case "poll":
      return (
        <div className="bmk-poll">
          <ul>
            {block.options.map((o, i) => (
              <li key={i} className={o.winner ? "bmk-poll-winner" : undefined}>
                <span>{o.label}</span>
                {o.percent != null ? (
                  <>
                    <b>{o.percent}%</b>
                    <progress max={100} value={o.percent}>
                      {o.percent}%
                    </progress>
                  </>
                ) : (
                  o.votes != null && <b>{full.format(o.votes)}</b>
                )}
              </li>
            ))}
          </ul>
          {block.footer && <p className="meta">{block.footer}</p>}
        </div>
      );
    case "facts":
      return block.items.length ? (
        <ul className="bmk-facts">
          {block.items.map((f, i) => (
            <Fact key={i} fact={f} />
          ))}
        </ul>
      ) : null;
    case "metrics":
      return <PluginMetrics items={block.items} mode={mode} />;
    case "thread":
      return (
        <ol className="bmk-thread">
          {block.posts.map((p, i) => (
            <li key={i} className={i === block.activeIndex ? "bmk-thread-active" : undefined} aria-current={i === block.activeIndex ? "true" : undefined}>
              <ViewBody view={p} />
            </li>
          ))}
        </ol>
      );
    case "comments":
      return block.items.length ? (
        <section className="bmk-comments">
          {block.title && <h4>{block.title}</h4>}
          <CommentList nodes={block.items} depth={0} />
        </section>
      ) : null;
    case "file":
      return <FileBlock block={block} />;
    case "actions":
      return <Actions items={block.items} />;
    case "disclosure":
      return (
        <details className="bmk-disclosure" open={block.open || undefined}>
          <summary>{block.summary}</summary>
          {block.blocks.map((b, i) => (
            <Block key={i} block={b} />
          ))}
        </details>
      );
  }
}

/** Plugin-authored HTML for part of a post. Its scoped CSS (/plugins.css, by [data-plugin]) styles it. */
function RawBlock({ html }: { html: string }) {
  const clean = useMemo(() => sanitize(html, true), [html]);
  return <div className="bmk-custom" data-custom="" dangerouslySetInnerHTML={{ __html: clean }} />;
}

function ArticleBlock({ html }: { html: string }) {
  const clean = useMemo(() => sanitize(html), [html]);
  return <div className="reader-body" dir="auto" dangerouslySetInnerHTML={{ __html: clean }} />;
}

function HeaderBlock({ block }: { block: Extract<SerializedBlock, { kind: "header" }> }) {
  const a = block.author;
  const timeHref = safeHref(block.timeUrl);
  const time = block.time && (timeHref ? <a className="bmk-time meta" href={timeHref}><Time iso={block.time} /></a> : <span className="bmk-time"><Time iso={block.time} /></span>);
  if (a) {
    const identity = (
      <>
        <span className="bmk-name">
          <b dir="auto">{a.name}</b>
          {a.verified && <Verified />}
        </span>
        {a.handle && <span className="meta">{a.handle.startsWith("@") ? a.handle : `@${a.handle}`}</span>}
        {block.subtitle && <span className="meta">{block.subtitle}</span>}
      </>
    );
    return (
      <header className="bmk-header">
        <Avatar src={a.avatar} name={a.name} size={36} className={a.avatar ? "avatar" : "avatar bmk-avatar-initial"} />
        <div className="bmk-who">
          {safeHref(a.url) ? (
            <a className="bmk-author-link" href={safeHref(a.url)}>
              {identity}
            </a>
          ) : (
            identity
          )}
        </div>
        {block.badge && <span className="bmk-chip">{block.badge}</span>}
        {time}
      </header>
    );
  }
  return (
    <header className="bmk-header bmk-site-header">
      {block.icon && (
        <span className={cn("bmk-head-icon", tone(block.iconTone))}>
          <Icon name={block.icon} />
        </span>
      )}
      {block.site?.icon && <Img className="bmk-site-icon web-icon" src={block.site.icon} width={16} height={16} />}
      {block.site?.name && <span className="meta">{block.site.name}</span>}
      {block.subtitle && <span className="meta">{block.subtitle}</span>}
      {block.badge && <span className="bmk-chip">{block.badge}</span>}
      {time}
    </header>
  );
}

function Chip({ chip }: { chip: ChipItem }) {
  const href = safeHref(chip.url);
  const cls = cn("bmk-chip", chip.mono && "bmk-chip-mono", tone(chip.tone));
  const inner = (
    <>
      <Dot color={chip.color} />
      {chip.label}
    </>
  );
  return href ? (
    <a className={cls} href={href}>
      {inner}
    </a>
  ) : (
    <span className={cls}>{inner}</span>
  );
}

function CodeBlock({ block }: { block: Extract<SerializedBlock, { kind: "code" }> }) {
  const lines = block.maxLines && block.maxLines > 0 ? block.maxLines : undefined;
  const pre = (
    <pre className={cn("bmk-code", block.compact && "bmk-code-compact", block.wrap && "bmk-code-wrap")} data-lines={lines} style={lines ? ({ "--bmk-lines": lines } as React.CSSProperties) : undefined} tabIndex={lines ? 0 : undefined}>
      <code>{block.code}</code>
    </pre>
  );
  if (!block.copyable) return pre;
  return (
    <div className="bmk-code-block">
      {pre}
      <CopyButton className="bmk-copy bmk-code-copy" value={block.code} label="Copy code" />
    </div>
  );
}

function Fact({ fact }: { fact: FactItem }) {
  const label = safeHref(fact.url) ? <a href={safeHref(fact.url)}>{fact.label}</a> : fact.label;
  return (
    <li>
      {fact.icon && <Icon name={fact.icon} />}
      <span className="bmk-fact-label">{label}</span>
      {fact.rating != null && <Rating value={fact.rating} />}
      {fact.value && <span className="meta">{fact.value}</span>}
      {fact.copy && <CopyButton className="bmk-copy" value={fact.copy} label={`Copy ${fact.label}`} />}
    </li>
  );
}

/** Five stars, filled to `value` (0 to 5) from the left. */
function Rating({ value }: { value: number }) {
  const clamped = Math.min(5, Math.max(0, value));
  const stars = (
    <>
      {[0, 1, 2, 3, 4].map((i) => (
        <svg key={i} viewBox="0 0 24 24" aria-hidden="true">
          <path d={ICONS.star[0]} />
        </svg>
      ))}
    </>
  );
  return (
    <span className="bmk-rating" role="img" aria-label={`${clamped} out of 5`}>
      <span className="bmk-rating-base">{stars}</span>
      <span className="bmk-rating-fill" style={{ width: `${(clamped / 5) * 100}%` }}>
        {stars}
      </span>
    </span>
  );
}

// ----- Metrics

/** A post's counts line: icon and number, a coloured dot, a face, or a time; compact numbers on cards, whole ones on the opened post. */
export function PluginMetrics({ items, mode, className, as: Tag = "footer" }: { items: MetricItem[]; mode: ViewMode; className?: string; as?: ElementType }) {
  if (!items.length) return null;
  return (
    <Tag className={cn("metrics", className)}>
      {items.map((m, i) => (
        <Metric key={i} item={m} mode={mode} />
      ))}
    </Tag>
  );
}

function Metric({ item: m, mode }: { item: MetricItem; mode: ViewMode }) {
  const formatted = typeof m.value === "number" ? (mode === "detail" ? full : compact).format(m.value) : m.value;
  const hasValue = formatted != null && formatted !== "";
  const tip = m.title ?? (typeof m.value === "number" ? `${full.format(m.value)}${m.label ? ` ${m.label}` : ""}` : m.label);
  const cls = cn("bmk-metric", tone(m.tone), m.active && "bmk-active");
  const inner = (
    <>
      {m.avatar && <Img className="avatar bmk-metric-avatar" src={m.avatar} width={16} height={16} />}
      <Dot color={m.dot} />
      {m.icon && <Icon name={m.icon} label={m.label} />}
      {hasValue && <b>{formatted}</b>}
      {!hasValue && m.label}
      {m.time && <Time iso={m.time} />}
    </>
  );
  const href = safeHref(m.url);
  return href ? (
    <a className={cls} href={href} title={tip}>
      {inner}
    </a>
  ) : (
    <span className={cls} title={tip}>
      {inner}
    </span>
  );
}

// ----- Media

function MediaBlock({ block }: { block: Extract<SerializedBlock, { kind: "media" }> }) {
  const { items, layout } = block;
  if (!items.length) return null;
  const first = items[0]!;
  if (layout === "hero" && first.src) {
    return (
      <div className="bmk-hero">
        <Img src={first.src} alt={first.alt} />
        {block.heroTitle && (
          <h3 className="bmk-hero-title" dir="auto">
            {block.heroTitle}
          </h3>
        )}
      </div>
    );
  }
  const cls = layout === "gallery" ? "bmk-gallery" : items.length > 1 ? `media bmk-media-n${Math.min(items.length, 4)}` : "bmk-media-single";
  const grid = (
    <div className={cls}>
      {items.map((item, i) => (
        <MediaCell key={i} item={item} />
      ))}
    </div>
  );
  return block.spoiler ? (
    <details className="bmk-spoiler">
      <summary>{block.spoiler}</summary>
      {grid}
    </details>
  ) : (
    grid
  );
}

function MediaCell({ item }: { item: MediaItem }) {
  const ctx = useView();
  // A saved video names no attachment to play, so find the one it plays; uploaded files have no other quality.
  const saved = item.type === "video" && item.playAttachment === undefined && ctx.bookmark.plugin !== "files" ? ctx.bookmark.attachments.findIndex((a) => a.type === "video" && a.path && mediaSrc(a) === item.src) : -1;
  const index = typeof item.playAttachment === "number" ? item.playAttachment : saved >= 0 ? saved : undefined;
  const dl = index === undefined ? undefined : ctx.downloads[index];
  const attachment = dl?.saved ?? (index === undefined ? undefined : ctx.bookmark.attachments[index]);
  const quality = ctx.playable && index !== undefined && attachment;
  if (item.type === "audio" && item.src) return <audio className="bmk-audio" src={item.src} controls preload="none" />;

  const portrait = item.portrait && "bmk-portrait";
  // A video with a file to play, or one just saved here: the player skin takes it over.
  const file = dl?.saved?.path ? mediaSrc(dl.saved) : item.type === "video" && item.playAttachment === undefined ? item.src : undefined;
  if (file) {
    const slot = { src: file, poster: item.poster ?? (item.type === "video" ? undefined : item.src), width: item.width, height: item.height, loop: item.loop, muted: item.muted, autoPlay: !!dl?.saved };
    return (
      <div className={cn("bmk-media-cell", portrait)}>
        {quality ? <SavedVideo key={attachment.url} index={index} attachment={attachment} {...slot} /> : <VideoSlot {...slot} />}
      </div>
    );
  }

  const src = item.type === "video" ? item.poster : item.src;
  const img = src && <Img src={src} alt={item.alt} width={item.width} height={item.height} />;
  const overlay = (
    <>
      {item.type === "video" && (
        <span className="bmk-play">
          <Icon name="play" label="Play" />
        </span>
      )}
      {item.badge && <span className="bmk-badge">{item.badge}</span>}
    </>
  );
  const cls = cn("bmk-media-cell", item.paper && "bmk-paper", portrait, item.fit && `bmk-${item.fit}`);
  // A cover fills the frame it names: YouTube's 4:3 thumbnail has black bars above and below its 16:9 picture.
  const style = item.fit === "cover" && item.aspect ? { aspectRatio: item.aspect } : undefined;
  const href = safeHref(item.url);

  if (item.playAttachment !== undefined) {
    const playable = ctx.playable && index !== undefined;
    const attrs = {
      className: cls,
      style,
      "data-play": playable ? String(index) : "",
      "data-managed": "", // media.tsx leaves this poster to React
      "aria-busy": dl?.busy || undefined,
      "data-error": dl?.error,
    };
    const start = (e: { preventDefault(): void }) => {
      if (!playable) return;
      e.preventDefault();
      ctx.download(index!);
    };
    const key = (e: KeyboardEvent) => (e.key === "Enter" || e.key === " ") && start(e);
    const poster = href ? (
      <a {...attrs} href={href} onClick={start}>
        {img}
        {overlay}
      </a>
    ) : (
      <div {...attrs} role={playable ? "button" : undefined} tabIndex={playable ? 0 : undefined} aria-label={playable ? "Download and play video" : undefined} onClick={start} onKeyDown={playable ? key : undefined}>
        {img}
        {overlay}
      </div>
    );
    // The menu sits beside the poster, not in it: a button can't live inside its link.
    return quality ? (
      <div className={cn("bmk-quality-host", portrait)}>
        {poster}
        <QualityMenu key={attachment.url} index={index} attachment={attachment} busy={!!dl?.busy} />
      </div>
    ) : (
      poster
    );
  }

  const body =
    href && ctx.mode === "detail" ? (
      <a className={cls} style={style} href={href}>
        {img}
        {overlay}
      </a>
    ) : (
      <div className={cls} style={style}>
        {img}
        {overlay}
      </div>
    );
  return item.caption ? (
    <figure className="bmk-figure">
      {body}
      <figcaption className="meta">{item.caption}</figcaption>
    </figure>
  ) : (
    body
  );
}

/**
 * The heights a video can be saved at: those it offers, asked for on `load`, and the copies already saved, which work offline.
 * "auto" is a copy saved before its height was known; it sorts last and is asked for as height 0.
 */
function useQualities(index: number, attachment: Attachment) {
  const ctx = useView();
  const [offered, setOffered] = useState<number[] | Error>();
  const load = () => {
    if (Array.isArray(offered)) return;
    setOffered(undefined);
    api("GET /api/bookmarks/:id/media/qualities", { id: ctx.bookmark.id, query: { index } }).then(setOffered, setOffered);
  };
  const current = attachment.quality ? String(attachment.quality) : attachment.path ? "auto" : undefined;
  const copies = attachment.copies ?? (current ? { [current]: true } : {});
  const keys = [...new Set([...(Array.isArray(offered) ? offered.map(String) : []), ...Object.keys(copies)])].sort((a, b) => (Number(b) || 0) - (Number(a) || 0));
  const pick = (k: string) => k !== current && ctx.download(index, Number(k) || 0);
  return { offered, load, current, copies, keys, pick };
}

/** Before a video is saved, picks the height it's saved at, over its poster. */
function QualityMenu({ index, attachment, busy }: { index: number; attachment: Attachment; busy: boolean }) {
  const { offered, load, copies, keys, current, pick } = useQualities(index, attachment);
  const note = !offered ? "Loading…" : offered instanceof Error ? offered.message : !keys.length ? "No other qualities" : undefined;
  const label = (k: string) => `${k === "auto" ? "Auto" : `${k}p`}${copies[k] ? " · saved" : ""}`;
  return (
    <DropdownMenu onOpenChange={(open) => open && load()}>
      <DropdownTrigger render={<button type="button" className="bmk-quality" aria-label="Download quality" aria-busy={busy || undefined} disabled={busy} />}>
        {attachment.quality ? `${attachment.quality}p` : <Settings2Icon />}
      </DropdownTrigger>
      <DropdownContent align="end">
        {keys.map((k, i) => (
          <MenuItem key={k} index={i} label={label(k)} checked={k === current} onSelect={() => pick(k)} />
        ))}
        {note && <MenuItem index={keys.length} label={note} disabled />}
      </DropdownContent>
    </DropdownMenu>
  );
}

/** A saved video whose other heights are the player's renditions, so the skin's own Quality menu, beside Speed, switches between them. */
function SavedVideo({ index, attachment, ...slot }: { index: number; attachment: Attachment } & ComponentProps<typeof VideoSlot>) {
  const { load, current, copies, keys, pick } = useQualities(index, attachment);
  const [renditions] = useState(() => new Renditions());
  const [auto, setAuto] = useState(false);
  useEffect(load, []);
  useEffect(() => {
    const heights = keys.filter(k => k !== "auto");
    // These are local files. Auto picks the highest saved resolution without starting a download.
    const best = copies["auto"] ? "auto" : heights.find(k => copies[k]);
    renditions.update(heights, auto ? undefined : current, k => {
      setAuto(k === "auto");
      pick(k === "auto" ? best ?? "auto" : k);
    });
  });
  return <VideoSlot {...slot} renditions={renditions} />;
}

/** The rendition list Video.js's quality feature reads off a media element: selecting one asks for that height instead. */
class Renditions extends EventTarget {
  #items: { id: string; height: number; selected: boolean }[] = [];
  #pick?: (k: string) => void;
  update(keys: string[], current: string | undefined, pick: (k: string) => void) {
    this.#pick = pick;
    if (keys.length === this.#items.length && this.#items.every((r, i) => r.id === keys[i] && r.selected === (r.id === current))) return;
    this.#items = keys.map(k => ({ id: k, height: Number(k), selected: k === current }));
    this.dispatchEvent(new Event("change"));
  }
  [Symbol.iterator]() {
    return this.#items.values();
  }
  get selectedIndex() {
    return this.#items.findIndex((r) => r.selected);
  }
  set selectedIndex(i: number) {
    this.#pick?.(this.#items[i]?.id ?? "auto");
  }
}

// ----- Files

function FileBlock({ block }: { block: Extract<SerializedBlock, { kind: "file" }> }) {
  const { bookmark, mode } = useView();
  const a = bookmark.attachments[block.attachment];
  const preview = block.preview !== undefined ? bookmark.attachments[block.preview] : undefined;
  if (!a) return null;
  const src = mediaSrc(a);
  const poster = preview && mediaSrc(preview);
  const [width, height] = block.previewSize ?? [];
  const ext = block.name.match(/\.([a-z0-9]{1,5})$/i)?.[1]?.toUpperCase() ?? "FILE";
  const label = (
    <div>
      <h3 className="bmk-title" dir="auto">
        {block.name}
      </h3>
      <p className="meta">{formatSize(block.bytes)}</p>
    </div>
  );
  const video = a.type === "video" ? <VideoSlot src={src} poster={poster} /> : undefined;

  if (mode === "card") {
    if (a.type === "image") return <Img src={src} alt={block.name} />;
    const media =
      video ??
      (poster ? (
        <Img src={poster} width={width} height={height} />
      ) : (
        block.excerpt && (
          <pre className="bmk-code" dir="auto">
            {block.excerpt}
          </pre>
        )
      ));
    return media ? (
      <div className="bmk-file-card">
        {media}
        {label}
      </div>
    ) : (
      <div className="bmk-file-tile">
        <span className="bmk-file-icon">
          <Icon name="file" />
          <b>{ext}</b>
        </span>
        {label}
      </div>
    );
  }

  let body: ReactNode;
  if (a.type === "image") body = <Img src={src} alt={block.name} />;
  else if (video) body = video;
  else if (block.mime.startsWith("audio/")) body = <audio src={src} controls preload="metadata" />;
  else if (block.mime === "application/pdf" || ext === "PDF") body = <iframe className="bmk-pdf" src={`${src}#toolbar=0`} title={block.name} style={width && height ? { aspectRatio: `${width} / ${height}` } : undefined} />;
  else if (poster) body = <Img src={poster} width={width} height={height} />;
  else if (block.excerpt)
    body = (
      <pre className="bmk-code bmk-code-wrap" dir="auto">
        {block.excerpt}
      </pre>
    );
  return (
    <div className="bmk-file-detail">
      {label}
      {body}
    </div>
  );
}

// ----- Actions

function Actions({ items }: { items: ActionItem[] }) {
  const { onAction } = useView();
  const shown = items.filter((a) => (a.action === "link" ? safeHref(a.url) : a.action === "copy" || !!onAction));
  if (!shown.length) return null;
  return (
    <div className="bmk-actions">
      {shown.map((a, i) => {
        const icon = a.icon && <Icon name={a.icon} />;
        if (a.action === "link")
          return (
            <a key={i} className={cn("bmk-action", a.primary && "bmk-action-primary")} href={safeHref(a.url)}>
              {icon}
              {a.label}
            </a>
          );
        if (a.action === "copy")
          return (
            <button key={i} type="button" className={cn("bmk-action", a.primary && "bmk-action-primary")} onClick={() => copyTo(a.value ?? "")}>
              {icon}
              {a.label}
            </button>
          );
        return <ActionButton key={i} item={a} />;
      })}
    </div>
  );
}

const copyTo = (value: string) =>
  navigator.clipboard.writeText(value).then(
    () => void toastManager.add({ type: "success", title: "Copied" }),
    () => void toastManager.add({ type: "error", title: "Couldn’t copy" }),
  );

/** refresh / replies: busy while the app reloads the post, the reason beside it when that fails. */
function ActionButton({ item }: { item: ActionItem }) {
  const { onAction, describe } = useView();
  const [state, setState] = useState<{ busy: boolean; failure?: Failure }>({ busy: false });
  const run = () => {
    setState({ busy: true });
    onAction!(item.action as "refresh" | "replies").then(
      () => setState({ busy: false }),
      (e: ActionError) => setState({ busy: false, failure: describe?.(e) ?? { message: e.message } }),
    );
  };
  return (
    <>
      <button type="button" data-action={item.action} disabled={state.busy} aria-busy={state.busy || undefined} onClick={run}>
        {item.icon && <Icon name={item.icon} />}
        {item.label}
      </button>
      {state.failure && (
        <span className="action-failure" role="alert">
          {state.failure.message}
          {state.failure.fix && (
            <button type="button" onClick={state.failure.fix.run}>
              {state.failure.fix.label}
            </button>
          )}
        </span>
      )}
    </>
  );
}

// ----- Comments

const moreLabel = (n: number, depth: number) => `${n} more ${depth ? (n === 1 ? "reply" : "replies") : n === 1 ? "comment" : "comments"}`;

function Circle({ className, plus }: { className: string; plus?: boolean }) {
  return (
    <svg className={className} width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="7" />
      <path d={plus ? "M4.5 8h7M8 4.5v7" : "M4.5 8h7"} />
    </svg>
  );
}

/** A level of a comment tree: the first few, then one button to reveal the rest. */
function CommentList({ nodes, depth, shown = SHOWN[depth] ?? MORE }: { nodes: SerializedCommentNode[]; depth: number; shown?: number }) {
  const [revealed, setRevealed] = useState(false);
  const more = useRef<HTMLDivElement>(null);
  const rest = nodes.slice(shown);
  return (
    <div className="thread-list">
      {nodes.slice(0, shown).map((c, i) => (
        <Comment key={`${c.id ?? ""}:${i}`} c={c} depth={depth} />
      ))}
      {rest.length > 0 && (
        <div className="thread-more" ref={more}>
          <button
            type="button"
            className="thread-toggle"
            aria-expanded={revealed}
            hidden={revealed}
            onClick={() => {
              setRevealed(true);
              requestAnimationFrame(() => more.current?.querySelector<HTMLElement>(".thread-list a, .thread-list button")?.focus());
            }}
          >
            <Circle className="thread-plus" plus />
            <span>{moreLabel(rest.length, depth)}</span>
          </button>
          {revealed && <CommentList nodes={rest} depth={depth} shown={MORE} />}
        </div>
      )}
    </div>
  );
}

function Comment({ c, depth }: { c: SerializedCommentNode; depth: number }) {
  const kids = c.replies ?? [];
  const [open, setOpen] = useState(depth + 1 < SHOWN.length);
  const authorHref = safeHref(c.authorUrl);
  const timeHref = safeHref(c.timeUrl);
  const clean = useMemo(() => (c.html ? sanitize(c.html) : ""), [c.html]);
  return (
    <div className="thread-comment">
      <Avatar src={c.avatar} name={c.author} size={24} className="thread-avatar" />
      <div className="thread-body">
        <p className="meta">
          {authorHref ? <a href={authorHref}>{c.author}</a> : <b>{c.author}</b>}
          {c.badge && <span className="bmk-chip">{c.badge}</span>}
          {c.score != null && <span>{typeof c.score === "number" ? full.format(c.score) : c.score}</span>}
          {c.time && (timeHref ? <a href={timeHref}><Time iso={c.time} /></a> : <Time iso={c.time} />)}
        </p>
        {c.text && (
          <p className="text" dir="auto">
            <Runs content={c.text} />
          </p>
        )}
        {c.html && <div className="reader-body" dir="auto" dangerouslySetInnerHTML={{ __html: clean }} />}
        {c.blocks?.map((b, i) => (
          <Block key={i} block={b} />
        ))}
      </div>
      {kids.length > 0 && (
        <div className="thread-branch">
          <button type="button" className="thread-toggle" aria-expanded={open} aria-label={`Toggle ${kids.length} ${kids.length === 1 ? "reply" : "replies"}`} onClick={() => setOpen(!open)}>
            <Circle className="thread-minus" />
            <Circle className="thread-plus" plus />
            <span>{moreLabel(kids.length, 1)}</span>
          </button>
          {open && <CommentList nodes={kids} depth={depth + 1} />}
        </div>
      )}
    </div>
  );
}
