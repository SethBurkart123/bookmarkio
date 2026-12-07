/**
 * A worker called like a function, for models: onnxruntime-node blocks the event loop under Bun.
 * The worker must answer every message, one at a time and in request order, with { data } or { error }.
 * It may post { progress } in between (a model download), which goes to onProgress.
 */
export function workerCall<In, Out>(url: URL, onProgress?: (progress: any) => void): { call(message: In): Promise<Out>; close(): void } {
  let worker: Worker | undefined;
  const replies: PromiseWithResolvers<Out>[] = [];
  return {
    call(message) {
      if (!worker) {
        worker = new Worker(url, { ref: false });
        worker.onmessage = ({ data }) => {
          if (data.progress) return onProgress?.(data.progress);
          const reply = replies.shift()!;
          data.error ? reply.reject(new Error(data.error)) : reply.resolve(data.data);
        };
        worker.onerror = (e) => {
          worker = undefined; // the next call starts a fresh one
          replies.splice(0).forEach((r) => r.reject(e));
        };
      }
      const reply = Promise.withResolvers<Out>();
      replies.push(reply);
      worker.postMessage(message);
      return reply.promise;
    },
    close() {
      if (worker) {
        worker.onmessage = worker.onerror = null;
        worker.terminate();
      }
      worker = undefined;
      replies.splice(0).forEach((r) => r.reject(new Error("worker closed")));
    },
  };
}
