import "./bridge.ts";
import { CSPProvider } from "@base-ui/react/csp-provider";
import { createRoot } from "react-dom/client";
import { exposed, post, route } from "./bridge.ts";
import { GraphSurface } from "./surfaces/graph.tsx";
import { PageSurface } from "./surfaces/page.tsx";
import { PostSurface } from "./surfaces/post.tsx";
import { FluidProvider, Held, MediaViewer, ToastProvider, holdClipTime, keepDocuments, recover } from "../../ui/embed.ts";

/**
 * One web view shows one thing the iOS app pushed: #/page/<id> is a page in the desktop's editor, #/post/<id> an opened
 * bookmark as the desktop draws it, #/graph the map of every page. Everything around them (navigation, lists, menus,
 * sheets) is native. A view the app started ahead of time loads with no route, the code parsed and waiting, and is told
 * what to show through show().
 */
// Plugin-drawn blocks (X articles, map cards) take their styles from the server, as on desktop. Linked as the page loads
// rather than from React, which holds a view's first render until its stylesheets arrive.
document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/plugins.css" }));

// Pages open, and take edits, without the server.
keepDocuments();

function Surface({ kind, id }: { kind?: string; id?: string }) {
  if (kind === "page" && id) return <PageSurface id={id} />;
  if (kind === "post" && id) return <PostSurface id={id} />;
  if (kind === "graph") return <GraphSurface />;
  return <p className="p-6 text-muted-foreground text-sm">Nothing to show.</p>;
}

function show(route: string) {
  const [, kind, raw, at] = route.match(/^#\/(page|post|graph)(?:\/(.+?))?(?:\?t=(\d+))?$/) ?? [];
  const id = raw && decodeURIComponent(raw);
  // A post opened from a timestamp citation starts its transcript at that moment, as on desktop.
  if (kind === "post" && id && at) holdClipTime(id, Number(at));

  // ui/url.ts dropped the #route while loading. Put it back, so a reload (Discard on a held draft reloads) shows the same page.
  if (location.hash !== route) history.replaceState(history.state, "", location.pathname + location.search + route);

  createRoot(document.getElementById("root")!).render(
    <CSPProvider disableStyleElements>
      <FluidProvider>
        <ToastProvider>
          <Surface kind={kind} id={id} />
          {/* Tapping a photo in a post opens it full size, as on desktop. */}
          <MediaViewer />
          {/* An edit the server couldn't take (changed or deleted elsewhere) waits here to be kept, copied or discarded. */}
          <Held />
        </ToastProvider>
      </FluidProvider>
    </CSPProvider>,
  );
  post({ type: "ready" });
}

if (route) show(route);
else
  exposed.show = (next) => {
    exposed.show = undefined;
    recover(); // what other views left unsaved since this one started
    show("#/" + next);
  };
