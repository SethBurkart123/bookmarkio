import type { Database } from "bun:sqlite";
import type { AppEvent } from "../src/contracts";
import type { createLibrary } from "./library";

export function hostedEvents(db: Database, library: ReturnType<typeof createLibrary>) {
  const latest = db.query<{ seq: number }, [number]>("SELECT coalesce(max(seq),0) AS seq FROM changes WHERE owner=?");
  const updates = db.query<{ seq: number; entity: string; id: string }, [number, number]>(
    "SELECT seq,entity,id FROM changes WHERE owner=? AND seq>? ORDER BY seq LIMIT 256"
  );
  const account = db.query<{ id: string }, [number, string]>(
    "SELECT value->>'$' AS id FROM changes WHERE owner=? AND entity='bookmark' AND id=? AND field='accountId'"
  );
  const encoder = new TextEncoder();
  return (owner: number, req: Request, authenticated: () => boolean) => {
    const head = latest.get(owner)!.seq;
    const resume = req.headers.get("last-event-id");
    let cursor = resume && /^\d+$/.test(resume) && Number(resume) <= head ? Number(resume) : head;
    let timer: ReturnType<typeof setInterval>;
    let cleanup: () => void;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        cleanup = () => {
          closed = true;
          clearInterval(timer);
          req.signal.removeEventListener("abort", stop);
        };
        const stop = () => {
          if (closed) return;
          cleanup();
          controller.close();
        };
        req.signal.addEventListener("abort", stop, { once: true });
        controller.enqueue(encoder.encode("id: " + cursor + "\n: connected\n\n"));
        let heartbeat = Date.now();
        timer = setInterval(() => {
          try {
            if (req.signal.aborted || !authenticated()) return stop();
            if ((controller.desiredSize ?? 0) <= 0) return;
            const rows = updates.all(owner, cursor);
            if (!rows.length) {
              if (Date.now() - heartbeat < 15_000) return;
              controller.enqueue(encoder.encode(": keepalive\n\n"));
            } else {
              const events = new Map<string, AppEvent>();
              for (const { entity, id } of rows) {
                if (entity === "bookmark" || entity === "page") {
                  const key = entity + "/" + id;
                  if (events.has(key)) continue;
                  if (entity === "bookmark") {
                    events.set(key, { type: "bookmark", id, accountId: account.get(owner, id)?.id ?? "" });
                  } else {
                    const page = library.document(owner, "page", id)?.detail;
                    events.set(key, page && "markdown" in page ? { type: "page", page: library.pageSummary(owner, page) } : { type: "page.deleted", ids: [id] });
                  }
                } else if (entity === "collection") events.set(entity, { type: "collections" });
                else if (entity === "view") events.set(entity, { type: "views" });
                else if (entity === "tag") events.set(entity, { type: "tags" });
              }
              cursor = rows[rows.length - 1]!.seq;
              // Advance the replay cursor only after the entire batch reaches EventSource.
              const frames = Array.from(events.values(), e => "data: " + JSON.stringify(e) + "\n\n").join("");
              controller.enqueue(encoder.encode(frames + "id: " + cursor + "\n\n"));
            }
            heartbeat = Date.now();
          } catch {
            stop();
          }
        }, 1000);
        if (req.signal.aborted) stop();
      },
      cancel() { cleanup(); },
    });
    return new Response(stream, { headers: {
      "Content-Type": "text/event-stream", "Cache-Control": "private, no-store", "X-Accel-Buffering": "no",
    } });
  };
}
