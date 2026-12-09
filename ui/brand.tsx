// The logo, drawn in the app's own foreground colour so it follows the theme. Source SVGs live in brand/final.
import type { SVGProps } from "react";

/** The folded ribbon on its own. */
export function BrandMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 120 120" fill="none" aria-hidden="true" {...props}>
      <path d="M34 14h52v8l-52 16z" fill="currentColor" />
      <path d="M34 43l52-16v73l-26-18-26 18z" fill="currentColor" />
    </svg>
  );
}

/** The monoline wordmark; its i-dot is a small ribbon. */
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
      <path d="M635.75 0h16v22l-8-6-8 6z" fill="currentColor" />
    </svg>
  );
}

/** The folded ribbon and the wordmark as one lockup, sized so the ribbon is about as tall as the capitals. */
export function BrandLockup(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="-4 -17 911 138" fill="none" role="img" aria-label="Bookmarkio" {...props}>
      <g transform="translate(5 -8) scale(1.0833)" fill="currentColor">
        <path d="M34 14h52v8l-52 16z" />
        <path d="M34 43l52-16v73l-26-18-26 18z" />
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
      <path d="M799.75 0h16v22l-8-6-8 6z" fill="currentColor" />
    </svg>
  );
}
