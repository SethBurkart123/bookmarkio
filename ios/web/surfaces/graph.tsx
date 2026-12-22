import { Graph } from "../../../ui/embed.ts";

/** Every page and folder with the links between them; a tap on one opens it in the app (bridge.ts). */
export function GraphSurface() {
  return (
    <div data-surface="graph" className="h-svh pb-[env(safe-area-inset-bottom)]">
      <Graph />
    </div>
  );
}
