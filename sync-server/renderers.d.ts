import type { SerializedView } from "../src/view";

export const catalog: { id: string; name: string; site?: string; loginUrl?: string; canFetch: boolean; canSync: boolean }[];
export function render(bookmark: Record<string, unknown>, view: "card" | "detail"): { view: SerializedView; html: string } | string | undefined;
export function timestampUrl(pluginId: string, url: URL, seconds: number): URL;
