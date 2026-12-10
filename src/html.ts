export class Html {
  constructor(readonly value: string) {}
  toString() {
    return this.value;
  }
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Tagged template that escapes every interpolation except nested html`` (or arrays of it). */
export function html(strings: TemplateStringsArray, ...values: unknown[]): Html {
  const part = (v: unknown): string =>
    v instanceof Html ? v.value
    : Array.isArray(v) ? v.map(part).join("")
    : v == null || v === false ? ""
    : String(v).replace(/[&<>"']/g, (c) => ESCAPES[c]!);
  return new Html(strings.reduce((out, s, i) => out + part(values[i - 1]) + s));
}
