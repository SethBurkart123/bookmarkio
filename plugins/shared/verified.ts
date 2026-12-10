import { html } from "../../src/contracts";

/** The platforms' filled verified seal with a contrasting check. Blue only: no plugin stores a business or government type. */
export const verified = html`<svg class="verified" viewBox="0 0 24 24" role="img" aria-label="Verified"><path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z" /><path d="m8.5 12.25 2.5 2.5 4.75-5" /></svg>`;

export const verifiedCss = `
.plugin-body .verified { width: 16px; height: 16px; flex: none; color: #1d9bf0; }
.plugin-body .verified path:first-child { fill: currentColor; }
.plugin-body .verified path:last-child { fill: none; stroke: #fff; stroke-width: 2.25; stroke-linecap: round; stroke-linejoin: round; }`;
