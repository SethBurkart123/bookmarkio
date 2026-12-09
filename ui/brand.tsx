// The logo, drawn with the app's own colours so the blue follows the theme. Source SVGs live in brand/final.
import type { SVGProps } from "react";

/** The bookmark tile on its own. */
export function BrandMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 120 120" fill="none" aria-hidden="true" {...props}>
      <rect x="8" y="8" width="104" height="104" rx="28" style={{ fill: "var(--brand)" }} />
      <path d="M40 28h40v68l-20-16-20 16z" fill="#fff" />
    </svg>
  );
}

/** The monoline wordmark; its i-dot is a small ribbon in the brand blue. */
export function Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="-2 -2 741 104" fill="none" role="img" aria-label="Bookmarkio" {...props}>
      <g stroke="currentColor" strokeWidth="13" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6.5 6.5V93.5M6.5 6.5H33a21.75 21.75 0 0 1 0 43.5H6.5M6.5 50H36a21.75 21.75 0 0 1 0 43.5H6.5" />
        <circle cx="116.25" cy="65" r="28.5" />
        <circle cx="203.25" cy="65" r="28.5" />
        <path d="M262.75 6.5V93.5M262.75 70L296.75 36.5M276.75 55L300.75 93.5" />
        <path d="M328.75 36.5V93.5M328.75 57.5a21 21 0 0 1 42 0V93.5M370.75 57.5a21 21 0 0 1 42 0V93.5" />
        <circle cx="472.25" cy="65" r="28.5" />
        <path d="M500.75 36.5V93.5" />
        <path d="M533.75 36.5V93.5M533.75 62a24 24 0 0 1 24-25.5" />
        <path d="M579.75 6.5V93.5M579.75 70L613.75 36.5M593.75 55L617.75 93.5" />
        <path d="M643.75 36.5V93.5" />
        <circle cx="701.25" cy="65" r="28.5" />
      </g>
      <path d="M635.75 0h16v22l-8-6-8 6z" style={{ fill: "var(--brand)" }} />
    </svg>
  );
}

/**
 * The tile and the wordmark as one lockup.
 * The tile is 1.3× the cap height and centred just below the cap-height centre, so it overhangs the letters
 * about equally above and below without riding high on the capital.
 */
export function BrandLockup(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="-4 -17 911 138" fill="none" role="img" aria-label="Bookmarkio" {...props}>
      <g transform="translate(-10 -23) scale(1.25)">
        <rect x="8" y="8" width="104" height="104" rx="28" style={{ fill: "var(--brand)" }} />
        <path d="M40 28h40v68l-20-16-20 16z" fill="#fff" />
      </g>
      <g transform="translate(164)" stroke="currentColor" strokeWidth="13" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6.5 6.5V93.5M6.5 6.5H33a21.75 21.75 0 0 1 0 43.5H6.5M6.5 50H36a21.75 21.75 0 0 1 0 43.5H6.5" />
        <circle cx="116.25" cy="65" r="28.5" />
        <circle cx="203.25" cy="65" r="28.5" />
        <path d="M262.75 6.5V93.5M262.75 70L296.75 36.5M276.75 55L300.75 93.5" />
        <path d="M328.75 36.5V93.5M328.75 57.5a21 21 0 0 1 42 0V93.5M370.75 57.5a21 21 0 0 1 42 0V93.5" />
        <circle cx="472.25" cy="65" r="28.5" />
        <path d="M500.75 36.5V93.5" />
        <path d="M533.75 36.5V93.5M533.75 62a24 24 0 0 1 24-25.5" />
        <path d="M579.75 6.5V93.5M579.75 70L613.75 36.5M593.75 55L617.75 93.5" />
        <path d="M643.75 36.5V93.5" />
        <circle cx="701.25" cy="65" r="28.5" />
      </g>
      <path d="M799.75 0h16v22l-8-6-8 6z" style={{ fill: "var(--brand)" }} />
    </svg>
  );
}
