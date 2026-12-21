import type { Api } from "../src/contracts.ts";

type Route = keyof Api;
type Options<R extends Route> = (R extends `${string}:id${string}` ? { id: string } : {}) &
  (R extends `${string}:owner${string}` ? { owner: string } : {}) &
  (Api[R] extends { in: infer B } ? { body: B } : {}) &
  (Api[R] extends { query: infer Q } ? { query?: Q } : {});
type Output<R extends Route> = Api[R] extends { out: infer O } ? O : void;

/** The X-Total-Count the server sent with a list (GET /api/bookmarks), keyed by that list. */
export const totals = new WeakMap<object, number>();

/** Calls a route of the server's Api, checked against the contract: api("POST /api/accounts", { body: { plugin } }). */
export async function api<R extends Route>(
  route: R,
  ...[options]: {} extends Options<R> ? [Options<R>?] : [Options<R>]
): Promise<Output<R>> {
  const { id = "", owner = "", body, query = {} } = (options ?? {}) as { id?: string; owner?: string; body?: unknown; query?: Record<string, unknown> };
  const [method, path] = route.split(" ") as [string, string];
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) for (const v of [value].flat()) if (v != null && v !== "") params.append(key, String(v));
  return send(method, path.replace(":owner", encodeURIComponent(owner)).replace(":id", encodeURIComponent(id)) + (params.size ? `?${params}` : ""), body);
}

/** One JSON request. Every write carries a JSON body, {} if nothing else, since the hosted server only accepts writes as JSON. */
export async function send(method: string, url: string, body?: unknown) {
  const write = method !== "GET";
  const res = await fetch(url, {
    method,
    headers: write ? { "content-type": "application/json" } : undefined,
    body: write ? JSON.stringify(body ?? {}) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(errorMessage(text) || `${method} ${url} failed (${res.status})`), { status: res.status });
  if (!text) return undefined;
  const out = JSON.parse(text);
  const total = res.headers.get("x-total-count");
  if (total) totals.set(out, Number(total));
  return out;
}

function errorMessage(text: string): string {
  try {
    return JSON.parse(text).error;
  } catch {
    return text;
  }
}

const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const UNITS = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]] as const;

export function ago(iso: string) {
  const seconds = (Date.parse(iso) - Date.now()) / 1000;
  for (const [unit, size] of UNITS) if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  return "just now";
}

export function bytes(n: number) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  for (; n >= 1024 && i < units.length - 1; i++) n /= 1024;
  return `${n.toFixed(i > 0 && n < 10 ? 1 : 0)} ${units[i]}`;
}
