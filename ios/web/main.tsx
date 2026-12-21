import "./bridge.ts";
import { CSPProvider } from "@base-ui/react/csp-provider";
import { createRoot } from "react-dom/client";
import { post, route } from "./bridge.ts";
import { PageSurface } from "./surfaces/page.tsx";
import { PostSurface } from "./surfaces/post.tsx";
import { Held } from "../../ui/notes/held.tsx";
import { MediaViewer } from "../../ui/media.tsx";
import { ToastProvider } from "@/components/ui/toast";
import { FluidProvider } from "@/lib/fluid-provider";

/**
 * One web view shows one thing the iOS app pushed: #/page/<id> is a page in the desktop's editor, #/post/<id> an opened
 * bookmark as the desktop draws it. Everything around them (navigation, lists, menus, sheets) is native.
 */
function Surface() {
  const [, kind, raw] = route.match(/^#\/(page|post)\/(.+)$/) ?? [];
  const id = raw && decodeURIComponent(raw);
  if (kind === "page" && id) return <PageSurface id={id} />;
  if (kind === "post" && id) return <PostSurface id={id} />;
  return <p className="p-6 text-muted-foreground text-sm">Nothing to show.</p>;
}

// ui/url.ts dropped the #route while loading. Put it back, so a reload (Discard on a held draft reloads) shows the same page.
if (route && location.hash !== route) history.replaceState(history.state, "", location.pathname + location.search + route);

createRoot(document.getElementById("root")!).render(
  <CSPProvider disableStyleElements>
    <FluidProvider>
      <ToastProvider>
        {/* Plugin-drawn blocks (X articles, map cards) take their styles from the server, as on desktop. */}
        <link rel="stylesheet" href="/plugins.css" precedence="plugins" />
        <Surface />
        {/* Tapping a photo in a post opens it full size, as on desktop. */}
        <MediaViewer />
        {/* An edit the server couldn't take (changed or deleted elsewhere) waits here to be kept, copied or discarded. */}
        <Held />
      </ToastProvider>
    </FluidProvider>
  </CSPProvider>,
);
post({ type: "ready" });
