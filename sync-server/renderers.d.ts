import type { SerializedView } from "../src/view";

export const catalog: { id: string; name: string; site?: string; loginUrl?: string; canFetch: boolean; canSync: boolean }[];
export function render(bookmark: Record<string, unknown>, view: "card" | "detail"): SerializedView | undefined;
/** The welcome's sample posts, from src/samples.ts. */
export const samples: Record<string, unknown>[];
export function timestampUrl(pluginId: string, url: URL, seconds: number): URL;
