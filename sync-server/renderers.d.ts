export const catalog: { id: string; name: string; site?: string; loginUrl?: string; canFetch: boolean; canSync: boolean }[];
export function render(bookmark: Record<string, unknown>, view: "card" | "detail"): string | undefined;
