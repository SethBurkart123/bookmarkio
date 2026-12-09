import { html, type Html } from "../../src/contracts";

const SHOWN = [8, 3, 3]; // comments a list shows at first, by depth; deeper branches start folded
const MORE = 10; // comments each "more" reveals

const circle = (cls: string, bar = "") =>
  html`<svg class="${cls}" width="16" height="16" fill="none" stroke="currentColor" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7" /><path d="M4.5 8h7${bar}" /></svg>`;
const minus = circle("thread-minus");
const plus = circle("thread-plus", "M8 4.5v7");
const more = (n: number, depth: number) => `${n} more ${depth ? (n === 1 ? "reply" : "replies") : n === 1 ? "comment" : "comments"}`;

/** Plugins supply the comment body and children; PluginMarkup handles the thread buttons. */
export function thread<T>(top: T[], replies: (c: T) => T[], comment: (c: T) => Html): Html {
  const list = (items: T[], depth: number, shown = SHOWN[depth] ?? MORE, hidden = false): Html => html`<div class="thread-list"${hidden && html` hidden`}>
    ${items.slice(0, shown).map((c) => node(c, depth))}
    ${items.length > shown && html`<div class="thread-more"><button type="button" class="thread-toggle" aria-expanded="false">${plus}<span>${more(items.length - shown, depth)}</span></button>${list(items.slice(shown), depth, MORE, true)}</div>`}
  </div>`;
  const node = (c: T, depth: number): Html => {
    const kids = replies(c);
    const open = depth + 1 < SHOWN.length;
    return html`<div class="thread-comment">
      ${comment(c)}
      ${kids.length > 0 && html`<div class="thread-branch"><button type="button" class="thread-toggle" aria-expanded="${String(open)}" aria-label="Toggle ${kids.length} ${kids.length === 1 ? "reply" : "replies"}">${minus}${plus}<span>${more(kids.length, 1)}</span></button>${list(kids, depth + 1, SHOWN[depth + 1] ?? MORE, !open)}</div>`}
    </div>`;
  };
  return list(top, 0);
}

// Rails: each reply hangs off its parent's line by an elbow; a line runs on past every reply but the last.
export const threadCss = `
.thread-list > * + * { margin-top: 14px; }
.thread-comment > * + * { margin-top: 6px; }
.plugin-body .thread-comment > .meta { display: flex; align-items: center; gap: 8px; font-size: 13px; font-variant-numeric: tabular-nums; }
.plugin-body .thread-comment > .meta a { color: inherit; }
.plugin-body .thread-comment > .meta a:first-child { color: var(--foreground); font-weight: 500; }
.plugin-body :is(.thread-branch, .thread-more) { padding: 0; border: 0; border-radius: 0; }
.plugin-body :is(.thread-branch, .thread-more) > * + * { margin-top: 0; }
.plugin-body .thread-list .thread-toggle { display: flex; width: fit-content; align-items: center; gap: 8px; list-style: none; color: var(--muted-foreground); font-size: 13px; font-weight: 400; }
.plugin-body .thread-list .thread-toggle:hover { color: var(--foreground); }
.plugin-body .thread-list .thread-toggle:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; border-radius: 9999px; }
.thread-list .thread-toggle svg { flex: none; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; }
.thread-branch > .thread-toggle[aria-expanded="true"] > .thread-plus, .thread-branch > .thread-toggle[aria-expanded="false"] > .thread-minus, .thread-more > .thread-toggle[hidden] { display: none; }
.thread-branch > .thread-toggle[aria-expanded="true"] > span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.thread-branch > .thread-list { margin-top: 8px; padding-inline-start: 24px; }
.thread-branch .thread-list > * { position: relative; --thread-rail: color-mix(in srgb, var(--muted-foreground) 45%, transparent); }
.thread-branch .thread-list > :not(.thread-more:has(> [hidden].thread-toggle))::before { content: ""; position: absolute; inset-inline-start: -16px; top: -8px; width: 14px; height: 18px; border: solid var(--thread-rail); border-width: 0 0 1px; border-inline-start-width: 1px; border-end-start-radius: 8px; }
.thread-branch .thread-list > :not(:last-child)::after { content: ""; position: absolute; inset-inline-start: -16px; top: 0; bottom: -14px; border-inline-start: 1px solid var(--thread-rail); }
.thread-branch .thread-more > .thread-list { margin-top: 0; }
`;
