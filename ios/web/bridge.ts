/**
 * The page's side of the bridge to the iOS app. Messages go up through WKScriptMessageHandler ("bookmarkio"); the app
 * calls down through window.bookmarkio. Requests need nothing special: the page is served from the app's own scheme,
 * which forwards /api, /media and /plugins.css to your server with the signed-in session, so the token never reaches JS.
 */
// Straight from its own file, not ui/embed.ts: this module runs before the rest of ui/ loads (see route below), and
// clip-time.ts imports nothing.
import { takeClipTime } from "../../ui/clip-time.ts";

export type Message =
  | { type: "ready" }
  | { type: "open-page"; id: string | null }
  | { type: "open-post"; id: string; seconds?: number }
  | { type: "open-row"; database: string; row: string }
  | { type: "open-url"; url: string }
  | { type: "selection"; text?: string; seconds?: number }
  | { type: "title"; title: string; icon?: string | null }
  | { type: "error"; message: string; unreachable: boolean }
  | { type: "ws-open"; id: number; path: string }
  | { type: "ws-send"; id: number; data: string; binary: boolean }
  | { type: "ws-close"; id: number; code: number };

/** What the app asked this view to show. Read before the desktop's address handling (ui/url.ts) rewrites the address. */
export const route = location.hash;

type Handler = { postMessage(message: Message): void };
const handler = (window as unknown as { webkit?: { messageHandlers?: { bookmarkio?: Handler } } }).webkit?.messageHandlers?.bookmarkio;

/** Sends a message to the app; in a plain browser (the screenshot harness) it is logged instead. */
export function post(message: Message) {
  if (handler) handler.postMessage(message);
  else console.info("bookmarkio:", JSON.stringify(message));
}

/** What the app may call on the page. Each surface fills in what it supports. */
export const exposed: {
  show?: (route: string) => void;
  flush?: () => Promise<unknown>;
  command?: (name: string) => boolean;
  socket?: (id: number, event: "open" | "message" | "close", detail: { binary?: boolean; data?: string; code?: number; reason?: string }) => void;
} = {};
(window as unknown as { bookmarkio: typeof exposed }).bookmarkio = exposed;

/**
 * EventSource over fetch. WebKit's EventSource does not go through an app's URL scheme handler, and fetch does, with a
 * streamed body; this keeps the same shape (onopen, onmessage, onerror, close) and reconnects like the real one.
 */
class StreamedEventSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readyState = 0;
  onopen: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  private controller = new AbortController();

  constructor(readonly url: string) {
    super();
    void this.connect();
  }

  private emit(event: Event) {
    this.dispatchEvent(event);
    const own = (this as unknown as Record<string, ((e: Event) => void) | null>)["on" + event.type];
    own?.call(this, event);
  }

  private async connect() {
    while (this.readyState !== 2) {
      try {
        const res = await fetch(this.url, { headers: { accept: "text/event-stream", "cache-control": "no-cache" }, signal: this.controller.signal });
        // Refused for good (a guest on a page opened by its link), as a browser's EventSource gives up.
        if (res.status === 401) {
          this.readyState = 2;
          return this.emit(new Event("error"));
        }
        if (!res.ok || !res.body) throw new Error(String(res.status));
        this.readyState = 1;
        this.emit(new Event("open"));
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += value;
          let end: number;
          while ((end = buffer.search(/\r?\n\r?\n/)) >= 0) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end).replace(/^\r?\n\r?\n/, "");
            const data = block.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).replace(/^ /, "")).join("\n");
            const type = block.match(/^event: ?(.*)$/m)?.[1] ?? "message";
            if (data) this.emit(new MessageEvent(type, { data }));
          }
        }
      } catch {
        if (this.readyState === 2) return;
      }
      if (this.readyState === 2) return;
      this.readyState = 0;
      this.emit(new Event("error"));
      await new Promise((r) => setTimeout(r, 3000));
    }
  }

  close() {
    this.readyState = 2;
    this.controller.abort();
  }
}

if (handler) (window as unknown as { EventSource: unknown }).EventSource = StreamedEventSource;

/**
 * A page's live-editing socket (/v1/collab/<page>, y-websocket). WebKit can't send a WebSocket through the app's
 * scheme or with the session, so this stand-in asks the app to open the real one and passes frames both ways.
 * Any other WebSocket is left to WebKit.
 */
const sockets = new Map<number, RelayedWebSocket>();
let nextSocket = 1;
const toBase64 = (bytes: Uint8Array) => {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

class RelayedWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState = 0;
  binaryType: BinaryType = "blob";
  protocol = "";
  extensions = "";
  bufferedAmount = 0;
  onopen: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onclose: ((e: CloseEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  private readonly id = nextSocket++;

  constructor(readonly url: string, path: string) {
    super();
    sockets.set(this.id, this);
    post({ type: "ws-open", id: this.id, path });
  }

  private emit(event: Event) {
    this.dispatchEvent(event);
    const own = (this as unknown as Record<string, ((e: Event) => void) | null>)["on" + event.type];
    own?.call(this, event);
  }

  receive(event: "open" | "message" | "close", detail: { binary?: boolean; data?: string; code?: number; reason?: string }) {
    if (event === "open") {
      this.readyState = 1;
      this.emit(new Event("open"));
    } else if (event === "message" && this.readyState === 1) {
      const bytes = detail.binary ? fromBase64(detail.data ?? "") : undefined;
      const data = bytes ? (this.binaryType === "arraybuffer" ? bytes.buffer : new Blob([bytes])) : detail.data;
      this.emit(new MessageEvent("message", { data }));
    } else if (event === "close" && this.readyState !== 3) {
      const clean = detail.code === 1000;
      this.readyState = 3;
      sockets.delete(this.id);
      if (!clean) this.emit(new Event("error"));
      this.emit(new CloseEvent("close", { code: detail.code ?? 1006, reason: detail.reason ?? "", wasClean: clean }));
    }
  }

  send(data: string | ArrayBufferLike | ArrayBufferView | Blob) {
    if (this.readyState !== 1) throw new DOMException("The socket is not open", "InvalidStateError");
    if (typeof data === "string") return post({ type: "ws-send", id: this.id, data, binary: false });
    if (data instanceof Blob) return void data.arrayBuffer().then((b) => post({ type: "ws-send", id: this.id, data: toBase64(new Uint8Array(b)), binary: true }));
    const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
    post({ type: "ws-send", id: this.id, data: toBase64(bytes), binary: true });
  }

  close(code = 1000) {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    post({ type: "ws-close", id: this.id, code });
    this.receive("close", { code, reason: "" });
  }
}

if (handler) {
  const Native = window.WebSocket;
  const Relayed = function (this: unknown, url: string | URL, protocols?: string | string[]) {
    const target = new URL(String(url), location.href);
    // The page's own server: an address on this origin, or ws://app/... built from location.host.
    const ours = target.host === location.host || target.origin === location.origin;
    if (ours && /^\/(v1|api)\/collab\//.test(target.pathname)) return new RelayedWebSocket(target.href, target.pathname + target.search);
    return new Native(url, protocols);
  } as unknown as typeof WebSocket;
  Object.assign(Relayed, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
  (window as unknown as { WebSocket: typeof WebSocket }).WebSocket = Relayed;
  exposed.socket = (id, event, detail) => sockets.get(id)?.receive(event, detail);
}

// Every failed action reaches the app, which shows it the iOS way; nothing is left only in the console.
addEventListener("unhandledrejection", ({ reason }: PromiseRejectionEvent) => {
  const unreachable = reason instanceof TypeError && /load failed|fetch/i.test(reason.message);
  if (reason?.name === "AbortError") return;
  post({ type: "error", message: reason instanceof Error ? reason.message : String(reason), unreachable });
});

// Links leave the page: the app opens them in Safari's sheet. This listens in the bubble phase, after React's own
// handlers at the root, so a link the post handles itself (a video poster that plays in place) never opens Safari.
addEventListener(
  "click",
  (e) => {
    const link = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    // A link inside the document being edited belongs to the editor (a tap puts the caret there, its menu opens it).
    if (!link || e.defaultPrevented || link.isContentEditable) return;
    const url = new URL(link.href, location.href);
    if (url.protocol !== "http:" && url.protocol !== "https:") return;
    e.preventDefault();
    post({ type: "open-url", url: url.href });
  },
);

// The desktop's events for "show this page" and "open this post" become pushes in the app's navigation. A database's
// page row "peeks" beside it on desktop; the phone has no side panel, so it opens in full.
for (const name of ["bookmarkest:open-page", "bookmarkest:peek-page"]) {
  addEventListener(name, (e) => post({ type: "open-page", id: (e as CustomEvent<string | undefined>).detail ?? null }));
}
// A database's row opens as a native form of its properties, with the post or page behind it one tap further.
addEventListener("bookmarkest:open-row", (e) => {
  e.preventDefault();
  post({ type: "open-row", ...(e as CustomEvent<{ database: string; row: string }>).detail });
});
// A timestamp citation's moment goes along, since the post opens in a view of its own (main.tsx hands it to the transcript).
addEventListener("bookmarkest:open-post", (e) => {
  const id = (e as CustomEvent<string>).detail;
  post({ type: "open-post", id, seconds: takeClipTime(id) });
});
