const TRACKING = /^(utm_.*|fbclid|gclid|si)$/;

export function googleMapsUrl(url: URL) {
  return /^(?:maps\.google\.com|maps\.app\.goo\.gl)$/.test(url.hostname)
    || (url.hostname === "goo.gl" && url.pathname.startsWith("/maps/"))
    || (/^(?:www\.)?google\.com(?:\.[a-z]{2})?$/.test(url.hostname) && /^\/maps(?:\/|$)/.test(url.pathname));
}

/** Same link, same string: no fragment, no tracking parameters. */
export function normalise(url: URL): string {
  const clean = new URL(url);
  clean.hash = "";
  for (const key of [...clean.searchParams.keys()]) if (TRACKING.test(key)) clean.searchParams.delete(key);
  return clean.href;
}

// These three desktop plugins use stable public post IDs across URL variants.
export function quickLink(url: URL) {
  const { hostname, pathname } = url;
  const x = /^(mobile\.)?(x|twitter)\.com$/.test(hostname) && /^\/(\w+)\/status\/(\d+)\/?$/.exec(pathname);
  if (x) return { plugin: "x", externalId: x[2]!, url: "https://x.com/" + x[1] + "/status/" + x[2],
    meta: { author: { name: "", handle: "", verified: false }, text: "", entities: [], media: [], counts: {} } };

  const video = hostname === "youtu.be" ? pathname.slice(1) : /(^|\.)youtube\.com$/.test(hostname)
    && (url.searchParams.get("v") ?? pathname.match(/^\/shorts\/([\w-]+)/)?.[1]);
  if (video) {
    const href = "https://www.youtube.com/watch?v=" + encodeURIComponent(video);
    return { plugin: "youtube", externalId: video, url: href, meta: { isShort: pathname.startsWith("/shorts/") },
      attachments: [{ type: "video", url: href }] };
  }

  const short = hostname === "redd.it" && /^\/[a-z0-9]+\/?$/i.test(pathname);
  const path = short ? "/comments" + pathname : pathname;
  const post = (short || /^(?:(?:www|old|new|np)\.)?reddit\.com$/.test(hostname))
    && /^\/(?:r\/([\w-]+)\/)?comments\/([a-z0-9]+)(?:\/[^/]+(?:\/([a-z0-9]+))?)?\/?$/i.exec(path);
  if (post) return { plugin: "reddit", externalId: ((post[3] ? "t1_" : "t3_") + (post[3] ?? post[2])).toLowerCase(),
    url: "https://www.reddit.com" + path.replace(/\/$/, ""),
    meta: { kind: post[3] ? "comment" : "post", subreddit: post[1] ?? "", markdown: "", removed: false, deleted: false, media: [] } };

  const href = normalise(url);
  return { plugin: "web", externalId: href, url: href, meta: { siteName: hostname } };
}
