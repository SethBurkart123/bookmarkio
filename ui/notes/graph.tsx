import { ScanIcon, WaypointsIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { PageGraph, PageSummary } from "../../src/contracts.ts";
import { api } from "../api.ts";
import { Button } from "../components/fluid/button.tsx";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from "../components/ui/empty.tsx";
import { Switch } from "../components/fluid/switch.tsx";
import type { Plugin } from "../feed.tsx";
import { faviconOf } from "../filters.tsx";
import { openPage, usePages } from "./pages.ts";

type Node = (PageGraph["nodes"][number] | { kind: "folder"; id: string; title: string }) & { x: number; y: number; vx: number; vy: number; r: number; held?: boolean };

const BOOKMARKS = "bookmarkest.graph-bookmarks";
const LINK = 50; // a reference's rest length, in graph units
const REACH = 200; // the distance past which nodes stop repelling, in graph units
const SETTLED = 0.005; // the simulation's heat below which it stops

export function Graph({ current }: { current?: string }) {
  const pages = usePages();
  const [bookmarks, setBookmarks] = useState(() => {
    try {
      return localStorage.getItem(BOOKMARKS) === "true";
    } catch {
      return false;
    }
  });
  const canvas = useRef<HTMLCanvasElement>(null);
  const graph = useRef<ReturnType<typeof mount>>(undefined);
  useEffect(() => {
    graph.current = mount(canvas.current!);
    return graph.current.stop;
  }, []);
  useEffect(() => graph.current?.mark(current), [current]);
  useEffect(() => {
    if (!pages) return;
    let live = true;
    api("GET /api/pages/graph", { query: { bookmarks } }).then((g) => live && graph.current?.set(g, pages));
    return () => void (live = false);
  }, [pages, bookmarks]);

  return (
    <div className="relative size-full">
      <canvas ref={canvas} tabIndex={0} aria-label="Graph of pages, folders, and references" className="size-full touch-none text-xs outline-none" />
      {pages?.length === 0 && (
        <Empty className="absolute inset-0">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <WaypointsIcon />
            </EmptyMedia>
            <EmptyDescription>No pages yet</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      <div className="absolute top-3 right-3 flex items-center gap-1">
        <Switch
          size="compact"
          className="px-2 text-muted-foreground"
          label="Bookmarks"
          checked={bookmarks}
          onToggle={() => {
            setBookmarks(!bookmarks);
            try {
              localStorage.setItem(BOOKMARKS, String(!bookmarks));
            } catch {}
          }}
        />
        <Button variant="ghost" size="icon-compact" aria-label="Fit" onClick={() => graph.current?.fit()}>
          <ScanIcon />
        </Button>
      </div>
    </div>
  );
}

function mount(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d")!;
  let nodes: Node[] = [];
  let edges: [Node, Node, membership?: true][] = [];
  let near = new Map<Node, Set<Node>>();
  let view = { x: 0, y: 0, k: 1 };
  let fitting = true; // follows the layout until the reader pans or zooms
  let alpha = 0;
  let frame = 0;
  let hover: Node | undefined;
  let current: string | undefined;
  let press: { x: number; y: number; node?: Node; view: typeof view; moved?: boolean } | undefined;
  const pointers = new Map<number, { x: number; y: number }>(); // the mouse button or the fingers held down
  let color: Record<"fg" | "muted" | "brand" | "bg", string>;
  let plugins: Plugin[] = [];
  const icons = new Map<string, HTMLImageElement>();
  api("GET /api/plugins").then((list) => ((plugins = list), wake()), () => {});

  // Canvas takes only resolved colours, so each variable is read back through the canvas's own `color`.
  const theme = () => {
    const read = (name: string) => ((canvas.style.color = `var(--${name})`), getComputedStyle(canvas).color);
    color = { fg: read("foreground"), muted: read("muted-foreground"), brand: read("brand"), bg: read("background") };
    wake();
  };
  const dark = matchMedia("(prefers-color-scheme: dark)");
  dark.addEventListener("change", theme);
  const hovers = matchMedia("(hover: hover)").matches; // where nothing hovers to show one title, all of them show sooner
  const resize = new ResizeObserver(() => (fitting && fit(), wake())); // a pane that settles to its size still frames the layout
  resize.observe(canvas);

  function wake() {
    frame ||= requestAnimationFrame(step);
  }
  function step() {
    frame = 0;
    if (alpha > SETTLED) {
      tick();
      alpha *= 0.98;
      if (fitting) fit();
      wake();
    }
    draw();
  }
  const heat = (a: number) => ((alpha = Math.max(alpha, a)), wake());

  // shortcut: O(n²) repulsion, measured fine at 500 nodes; a Barnes–Hut quadtree if graphs reach several thousand.
  function tick() {
    for (let i = 0; i < nodes.length; i++)
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i]!, b = nodes[j]!;
        const dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy || 1;
        if (d2 > REACH * REACH) continue; // far nodes stop pushing, so the centre's pull keeps orphans close
        const f = (400 * alpha) / d2;
        a.vx += dx * f, a.vy += dy * f, b.vx -= dx * f, b.vy -= dy * f;
      }
    for (const [a, b] of edges) {
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1;
      const f = ((d - LINK) / d) * 0.5 * alpha / Math.min(near.get(a)!.size, near.get(b)!.size);
      a.vx += dx * f, a.vy += dy * f, b.vx -= dx * f, b.vy -= dy * f;
    }
    // The pull to the centre is weaker along the pane's longer side, so the layout takes the pane's shape.
    const tall = Math.min(3, Math.max(1 / 3, canvas.clientHeight / canvas.clientWidth || 1));
    for (const n of nodes) {
      n.vx = (n.vx - n.x * 0.02 * tall * alpha) * 0.6;
      n.vy = (n.vy - (n.y * 0.02 * alpha) / tall) * 0.6;
      if (!n.held) n.x += n.vx, n.y += n.vy;
    }
  }

  function draw() {
    const w = canvas.clientWidth, h = canvas.clientHeight, dpr = devicePixelRatio;
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) (canvas.width = w * dpr), (canvas.height = h * dpr);
    if (!color) theme();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.setTransform(dpr * view.k, 0, 0, dpr * view.k, dpr * view.x, dpr * view.y);
    const lit = hover && near.get(hover)!;
    const shown = (n: Node) => !hover || n === hover || lit!.has(n);
    ctx.lineWidth = 1 / view.k;
    for (const dashed of [true, false]) {
      ctx.setLineDash(dashed ? [4 / view.k, 4 / view.k] : []);
      for (const strong of [false, true]) {
        ctx.beginPath();
        for (const [a, b, membership] of edges) {
          if (Boolean(membership) !== dashed || (hover === a || hover === b) !== strong) continue;
          ctx.moveTo(a.x, a.y), ctx.lineTo(b.x, b.y);
        }
        ctx.strokeStyle = strong ? color.brand : color.muted;
        ctx.globalAlpha = strong ? 0.9 : hover ? 0.08 : 0.3;
        ctx.stroke();
      }
    }
    for (const n of nodes) {
      ctx.globalAlpha = shown(n) ? 1 : 0.2;
      ctx.beginPath();
      if (n.kind === "page") ctx.arc(n.x, n.y, n.r, 0, 2 * Math.PI);
      else ctx.roundRect(n.x - n.r, n.y - n.r, 2 * n.r, 2 * n.r, n.r / 3);
      ctx.fillStyle = n === hover ? color.brand : n.kind === "bookmark" ? color.bg : hover ? color.fg : color.muted;
      ctx.fill();
      if (n.kind === "bookmark") bookmark(n);
      if (n.id === current) ring(n);
    }
    // Titles in screen space, so they stay crisp; all of them fade in past a zoom, the hovered one always shows.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const { fontSize, fontFamily } = getComputedStyle(canvas);
    ctx.font = `${fontSize} ${fontFamily}`;
    ctx.textAlign = "center";
    ctx.lineWidth = 3;
    ctx.strokeStyle = color.bg;
    const all = Math.min(1, Math.max(0, hovers ? (view.k - 1.2) / 0.6 : (view.k - 0.2) / 0.2));
    for (const n of nodes) {
      const x = n.x * view.k + view.x, y = (n.y + n.r) * view.k + view.y + 14;
      const opacity = n.kind === "folder" ? 1 : all;
      ctx.globalAlpha = n === hover ? 1 : shown(n) ? opacity : opacity * 0.2;
      if (!ctx.globalAlpha || x < -100 || x > w + 100 || y < 0 || y > h + 20) continue;
      const title = n.title.length > 28 ? `${n.title.slice(0, 27)}…` : n.title || "Untitled";
      ctx.fillStyle = n === hover ? color.fg : color.muted;
      ctx.strokeText(title, x, y);
      ctx.fillText(title, x, y);
    }
    ctx.globalAlpha = 1;
  }

  function ring(n: Node) {
    ctx.beginPath();
    ctx.arc(n.x, n.y, n.r + 3 / view.k, 0, 2 * Math.PI);
    ctx.lineWidth = 2 / view.k;
    ctx.strokeStyle = color.brand;
    ctx.stroke();
    ctx.lineWidth = 1 / view.k;
  }

  // The platform's favicon in a rounded square, else a globe like PlatformIcon's for the plain web.
  function bookmark(n: Node & { kind: "bookmark" }) {
    ctx.strokeStyle = color.muted;
    ctx.stroke();
    let img = icons.get(n.plugin);
    const plugin = plugins.find((p) => p.id === n.plugin);
    const favicon = plugin && faviconOf(plugin);
    if (!img && favicon) {
      icons.set(n.plugin, (img = new Image()));
      img.onload = wake;
      img.src = favicon;
    }
    const s = n.r * 1.3;
    if (img?.naturalWidth) return ctx.drawImage(img, n.x - s / 2, n.y - s / 2, s, s);
    ctx.beginPath();
    ctx.arc(n.x, n.y, s / 2, 0, 2 * Math.PI);
    ctx.ellipse(n.x, n.y, s / 4, s / 2, 0, 0, 2 * Math.PI);
    ctx.moveTo(n.x - s / 2, n.y), ctx.lineTo(n.x + s / 2, n.y);
    ctx.stroke();
  }

  function fit() {
    if (!nodes.length) return;
    const xs = nodes.map((n) => n.x), ys = nodes.map((n) => n.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    // Room beside the outermost nodes for half their titles.
    const k = Math.min(2, (canvas.clientWidth - 176) / (x1 - x0 || 1), (canvas.clientHeight - 96) / (y1 - y0 || 1));
    view = { k, x: canvas.clientWidth / 2 - ((x0 + x1) / 2) * k, y: canvas.clientHeight / 2 - ((y0 + y1) / 2) * k };
    wake();
  }
  function zoom(x: number, y: number, by: number) {
    const k = Math.min(8, Math.max(0.05, view.k * by));
    view = { k, x: x - ((x - view.x) * k) / view.k, y: y - ((y - view.y) * k) / view.k };
    fitting = false;
    wake();
  }
  function at(e: PointerEvent) {
    const x = (e.offsetX - view.x) / view.k, y = (e.offsetY - view.y) / view.k;
    const away = (n: Node) => Math.hypot(n.x - x, n.y - y) - n.r;
    if (e.pointerType !== "touch") return nodes.findLast((n) => away(n) < 4 / view.k);
    // A finger covers several small nodes: the nearest one is meant.
    return nodes.filter((n) => away(n) < 20 / view.k).sort((a, b) => away(a) - away(b))[0];
  }

  const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void) => canvas.addEventListener(type, fn, { passive: false });
  on("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    if (pointers.size === 1) press = { x: e.offsetX, y: e.offsetY, node: at(e), view };
  });
  on("pointermove", (e) => {
    if (!press) {
      const node = at(e);
      if (node !== hover) {
        hover = node;
        canvas.style.cursor = node ? "pointer" : "";
        wake();
      }
      return;
    }
    const was = pointers.get(e.pointerId);
    if (!was) return;
    pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    if (pointers.size > 1) return pinchFingers(e, was);
    const touch = e.pointerType === "touch"; // a finger only pans and taps: under it a small node is easily grabbed by mistake
    const dx = e.offsetX - press.x, dy = e.offsetY - press.y;
    if (!press.moved && Math.hypot(dx, dy) < (touch ? 10 : 4)) return;
    press.moved = true;
    fitting = false;
    if (press.node && !touch) {
      press.node.held = true;
      press.node.x = (e.offsetX - view.x) / view.k;
      press.node.y = (e.offsetY - view.y) / view.k;
      heat(0.3);
    } else (view = { ...press.view, x: press.view.x + dx, y: press.view.y + dy }), wake();
  });
  // Scales by how far apart the two fingers move, and follows the point between them.
  function pinchFingers(e: PointerEvent, was: { x: number; y: number }) {
    const now = { x: e.offsetX, y: e.offsetY };
    const other = [...pointers].find(([id]) => id !== e.pointerId)![1];
    view = { ...view, x: view.x + (now.x - was.x) / 2, y: view.y + (now.y - was.y) / 2 };
    const apart = (p: typeof now) => Math.hypot(p.x - other.x, p.y - other.y) || 1;
    zoom((now.x + other.x) / 2, (now.y + other.y) / 2, apart(now) / apart(was));
  }
  // Lifting one of two fingers leaves the other panning on from where it is.
  function lift(e: PointerEvent) {
    pointers.delete(e.pointerId);
    const [left] = pointers.values();
    press = left && { ...left, view, moved: true };
  }
  on("pointercancel", lift);
  on("pointerup", (e) => {
    if (pointers.size > 1) return lift(e);
    const node = press?.node;
    if (node && !press!.moved) node.kind === "bookmark" ? dispatchEvent(new CustomEvent("bookmarkest:open-post", { detail: node.id })) : openPage(node.id);
    if (node) node.held = false;
    lift(e);
  });
  on("pointerleave", () => !press && hover && ((hover = undefined), wake()));
  on("wheel", (e) => {
    e.preventDefault();
    zoom(e.offsetX, e.offsetY, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)));
  });
  // Safari's trackpad pinch arrives as gesture events rather than ctrl+wheel.
  let pinch = 1;
  on("gesturestart" as "wheel", (e) => (e.preventDefault(), (pinch = 1)));
  on("gesturechange" as "wheel", (e) => {
    e.preventDefault();
    if (pointers.size) return; // fingers on a touch screen, which the pointer events above follow
    const scale = (e as unknown as { scale: number }).scale;
    zoom(e.offsetX, e.offsetY, scale / pinch);
    pinch = scale;
  });
  on("keydown", (e) => {
    const pan = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key];
    const by = { "+": 1.25, "=": 1.25, "-": 0.8 }[e.key];
    if (pan) (view = { ...view, x: view.x + pan[0]!, y: view.y + pan[1]! }), (fitting = false), wake();
    else if (by) zoom(canvas.clientWidth / 2, canvas.clientHeight / 2, by);
    else return;
    e.preventDefault();
  });

  return {
    set(g: PageGraph, pages: PageSummary[]) {
      const old = new Map(nodes.map((n) => [n.id, n]));
      const folders = pages.filter((p) => p.kind === "folder").map(({ id, title }) => ({ kind: "folder" as const, id, title }));
      nodes = [...g.nodes, ...folders].map((n, i) => {
        const was = old.get(n.id);
        // New nodes start on a sunflower spiral, so none share a point and the first layout unfolds evenly.
        const r = 10 * Math.sqrt(i + 0.5), turn = i * 2.39996;
        return { ...n, x: was?.x ?? r * Math.cos(turn), y: was?.y ?? r * Math.sin(turn), vx: 0, vy: 0, r: 0 };
      });
      const byId = new Map(nodes.map((n) => [n.id, n]));
      edges = g.edges.map((e) => [byId.get(e.from)!, byId.get(e.to)!]);
      for (const { id, parentId } of pages) {
        const parent = parentId ? byId.get(parentId) : undefined;
        const child = byId.get(id);
        if (parent?.kind === "folder" && child) edges.push([parent, child, true]);
      }
      near = new Map(nodes.map((n) => [n, new Set()]));
      for (const [a, b] of edges) near.get(a)!.add(b), near.get(b)!.add(a);
      for (const n of nodes) n.r = ((n.kind === "page" ? 4 : 5) + Math.sqrt(near.get(n)!.size) * 1.5) * (hovers ? 1 : 1.5);
      if (hover) hover = byId.get(hover.id);
      if (old.size) return heat(0.3);
      // The first layout runs to rest before anything is drawn, so the graph opens still and framed.
      for (alpha = 1; alpha > SETTLED; alpha *= 0.98) tick();
      if (fitting) fit();
      wake();
    },
    mark(id?: string) {
      current = id;
      wake();
    },
    fit() {
      fitting = true;
      fit();
    },
    stop() {
      cancelAnimationFrame(frame);
      resize.disconnect();
      dark.removeEventListener("change", theme);
    },
  };
}
