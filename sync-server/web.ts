import { assets } from "./assets.js";

const policy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self'; frame-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

export function webAsset(path: string) {
  if (!Object.hasOwn(assets, path)) return;
  const [file, type] = assets[path]!;
  return new Response(Bun.file(file), { headers: {
    "Content-Type": type, "Content-Security-Policy": policy, "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-cache", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY",
  } });
}

/** Configure the public origin for TLS termination on a proxy which rewrites Host. */
export function browserOrigin(req: Request) {
  if (process.env.SYNC_PUBLIC_ORIGIN) return new URL(process.env.SYNC_PUBLIC_ORIGIN).origin;
  const url = new URL(req.url);
  if (req.headers.get("x-forwarded-proto") === "https") url.protocol = "https:";
  return url.origin;
}

export function sessionCookie(req: Request, token: string) {
  const secure = browserOrigin(req).startsWith("https://") ? "; Secure" : "";
  return `bookmarkio_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? 90 * 86400 : 0}${secure}`;
}
