import { assets, shell } from "./assets.js";
import { shareHeaders } from "./share-routes";

const policy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; media-src 'self'; connect-src 'self'; frame-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

export function webAsset(path: string) {
  const entry = path === "/" || path === "/save";
  const resource = entry ? shell.get("index.html") : path === "/plugins.css" ? shell.get("plugins.css") : path.startsWith("/assets/") ? shell.get(path.slice(8)) : undefined;
  if (resource) {
    return new Response(resource, { headers: {
      "Content-Type": Bun.file(resource.name).type,
      "Cache-Control": entry || path === "/plugins.css" ? "no-cache" : "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY",
      "Content-Security-Policy": "script-src 'self'; frame-ancestors 'none'; form-action 'self'; object-src 'none'; base-uri 'none'",
    } });
  }
  if (!Object.hasOwn(assets, path)) return;
  const [file, type] = assets[path]!;
  return new Response(Bun.file(file), { headers: {
    "Content-Type": type, "Content-Security-Policy": policy, "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-cache", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY",
  } });
}

/** The web app for a page its link can edit: it shows that page alone (ui/main.tsx), under the stricter policy. */
export const linkEditor = () => new Response(shell.get("index.html"), { headers: { ...shareHeaders(), "Content-Security-Policy": policy } });

/** Configure the public origin for TLS termination on a proxy which rewrites Host. */
export function browserOrigin(req: Request) {
  if (process.env.SYNC_PUBLIC_ORIGIN) return new URL(process.env.SYNC_PUBLIC_ORIGIN).origin;
  const url = new URL(req.url);
  if (req.headers.get("x-forwarded-proto") === "https") url.protocol = "https:";
  return url.origin;
}

/** Ends the browser's sign-in: the cookie goes, and so does cached media, out of the next person's reach. */
export const signedOut = (req: Request) => ({ "Set-Cookie": sessionCookie(req, ""), "Clear-Site-Data": '"cache"' });

export function sessionCookie(req: Request, token: string) {
  const secure = browserOrigin(req).startsWith("https://") ? "; Secure" : "";
  return `bookmarkio_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? 90 * 86400 : 0}${secure}`;
}
