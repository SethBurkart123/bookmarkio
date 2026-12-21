export type OverlayState = {
  plugin: string;
  limit: number;
  saved: number;
  count: number;
  cache: () => { id: string; author?: string; text: string; visible: boolean; detail: boolean; saved: boolean; partial: boolean }[];
  events: { at: number; label: string; id: string; error?: boolean }[];
};

const CSS = `
:host { all: initial; position: fixed; right: 12px; bottom: 12px; z-index: 2147483647; font: 11px/1.4 ui-monospace, Menlo, monospace; color: #e5e5e5; }
* { box-sizing: border-box; margin: 0; }
.box { background: rgba(20,20,20,.92); border: 1px solid #333; border-radius: 8px; box-shadow: 0 4px 16px rgba(0,0,0,.3); overflow: hidden; }
button { all: unset; cursor: pointer; display: block; padding: 4px 8px; width: 100%; box-sizing: border-box; }
button:focus-visible { outline: 1px solid #a3c9ff; outline-offset: -2px; }
button:hover { background: #2a2a2a; }
.panel { width: min(350px, calc(100vw - 24px)); max-height: 50vh; overflow-y: auto; border-top: 1px solid #333; }
h2 { font-size: 10px; font-weight: 600; color: #aaa; padding: 6px 8px 2px; text-transform: uppercase; }
.row { display: flex; gap: 6px; }
.row > :first-child { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.open > :first-child { white-space: pre-wrap; word-break: break-word; }
.empty { padding: 2px 8px; }
.dim { color: #aaa; }
.on { color: #4ade80; }
.err { color: #f87171; }
`;

const FLAGS = [["visible", "v"], ["detail", "d"], ["saved", "s"], ["partial", "p"]] as const;

function el(tag: string, text = "", cls = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

export function createCaptureOverlay() {
  const host = document.createElement("bookmarkio-debug");
  const root = host.attachShadow({ mode: "closed" });
  const box = el("div", "", "box");
  root.append(el("style", CSS), box);
  const stats = el("span", "Measuring…", "dim");
  stats.title = "Cached post data as UTF-8 JSON · time in capture callbacks per second";

  function resources(bytes: number, ms: number) {
    const size = bytes < 1048576 ? Math.ceil(bytes / 1024) + " KiB" : (bytes / 1048576).toFixed(1) + " MiB";
    stats.textContent = size + " · " + ms.toFixed(1) + " ms/s";
  }

  let expanded = false;
  const opened = new Set<string>();

  function render(state: OverlayState) {
    if (!host.isConnected) document.documentElement?.append(host);
    const scroll = box.querySelector(".panel")?.scrollTop ?? 0;
    const toggle = el("button", `${state.plugin} · ${state.count}/${state.limit} cached · `);
    toggle.append(stats);
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.onclick = () => {
      expanded = !expanded;
      render(state);
    };
    box.replaceChildren(toggle);
    if (!expanded) return;

    const panel = el("div", "", "panel");
    panel.append(el("h2", "Activity"));
    for (const event of state.events) {
      const row = el("div", "", event.error ? "row err" : "row");
      row.title = event.label + " " + event.id;
      row.style.padding = "2px 8px";
      const id = event.id.length > 10 ? "…" + event.id.slice(-8) : event.id;
      row.append(el("span", `${event.label} ${id}`), el("span", new Date(event.at).toLocaleTimeString(), "dim"));
      panel.append(row);
    }
    if (!state.events.length) panel.append(el("div", "Waiting for activity", "dim empty"));
    panel.append(el("h2", `Cache · ${state.saved.toLocaleString()} tracked`));
    for (const post of state.cache()) {
      const row = el("button", "", opened.has(post.id) ? "row open" : "row");
      row.title = post.id;
      row.setAttribute("aria-expanded", String(opened.has(post.id)));
      const caption = `${post.author ? `${post.author}: ` : ""}${post.text || post.id}`;
      row.append(el("span", opened.has(post.id) ? post.id + "\n" + caption : caption.slice(0, 120)));
      for (const [key, letter] of FLAGS) {
        const flag = el("span", letter, post[key] ? "on" : "dim");
        flag.title = key;
        row.append(flag);
      }
      row.onclick = () => {
        if (!opened.delete(post.id)) opened.add(post.id);
        render(state);
      };
      panel.append(row);
    }
    box.append(panel);
    panel.scrollTop = scroll;
  }

  return { render, resources, destroy: () => host.remove() };
}
