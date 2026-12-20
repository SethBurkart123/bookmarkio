import type { Request, Status } from "./capture";

/** Asks the background; it answers status and pairing requests from the popup and settings page. */
export function ask(req: Exclude<Request, { type: "pair" }>): Promise<Status>;
export function ask(req: Extract<Request, { type: "pair" }>): Promise<{ ok: true; status: Status } | { ok: false; error: string }>;
export function ask(req: Request): Promise<unknown> {
  return browser.runtime.sendMessage(req);
}
