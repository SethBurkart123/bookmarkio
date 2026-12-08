// Bookmarkio web app: every node is built with createElement/textContent, never from HTML strings.
const app = document.getElementById("app");
const saveDialog = document.getElementById("save");

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
let epoch = 0; // bumped when the account changes; responses from an earlier account are dropped
async function call(method, path, body) {
  const started = epoch;
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body && JSON.stringify(body),
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (started !== epoch) throw new HttpError(0, "Signed out");
  if (!res.ok) throw new HttpError(res.status, data?.error || `Request failed (${res.status})`);
  return data;
}
const query = (params) => new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v != null)).toString();

function toast(message) {
  const el = h("div", { className: "toast", role: "status" }, message);
  document.body.append(el);
  setTimeout(() => el.remove(), 3500);
}
const fail = (e) => toast(e.message);

// ---- Safe URLs and markdown ----

function safeUrl(raw, image = false) {
  if (typeof raw !== "string") return null;
  if (raw.startsWith("/media/")) return raw;
  try {
    const u = new URL(raw, location.origin);
    if (u.protocol === "https:" || u.protocol === "http:" || (!image && u.protocol === "mailto:")) return u.href;
  } catch {}
  return null;
}
const localMedia = new Map(); // remote attachment url -> /media/<hash>, so archived article images load from the server
const link = (href, ...children) => {
  const url = safeUrl(href);
  return url ? h("a", { href: url, target: "_blank", rel: "noreferrer noopener" }, ...children) : h("span", {}, ...children);
};

const decodeRef = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const titles = new Map(); // "page:id" | "bookmark:id" -> title
function refLink(kind, id) {
  const key = `${kind}:${id}`;
  if (kind === "creator") return h("span", { className: "ref" }, "@" + id.split(":").slice(1).join(":"));
  if (kind !== "page" && kind !== "bookmark") return h("span", {}, `[[${key}]]`);
  const a = h("a", { className: "ref", href: `#/${kind === "page" ? "p" : "b"}/${encodeURIComponent(id)}` }, titles.get(key) || (kind === "page" ? "Page" : "Bookmark"));
  if (!titles.has(key) && kind === "bookmark")
    call("GET", "/v1/library/bookmark?" + query({ id }))
      .then((b) => titles.set(key, (a.textContent = b.title || b.text?.slice(0, 80) || b.url)))
      .catch(() => {});
  return a;
}

const INLINE = /`([^`]+)`|!\[([^\]]*)\]\(([^)\s]+)[^)]*\)|\[([^\]]+)\]\(([^)\s]+)[^)]*\)|!?\[\[(\w+):([^\]|]+)(?:\|[^\]]*)?\]\]|\*\*(.+?)\*\*|__(.+?)__|\*([^*\s][^*]*?)\*|_([^_\s][^_]*?)_|(https?:\/\/[^\s<)]+)/g;
function inline(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    out.push(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1] != null) out.push(h("code", {}, m[1]));
    else if (m[3] != null) {
      const src = safeUrl(localMedia.get(m[3]) || m[3], true);
      out.push(src ? h("img", { src, alt: m[2], loading: "lazy" }) : m[2]);
    } else if (m[5] != null) out.push(link(m[5], ...inline(m[4])));
    else if (m[6] != null) out.push(refLink(m[6], decodeRef(m[7])));
    else if (m[8] != null || m[9] != null) out.push(h("strong", {}, ...inline(m[8] ?? m[9])));
    else if (m[10] != null || m[11] != null) out.push(h("em", {}, ...inline(m[10] ?? m[11])));
    else out.push(link(m[12], m[12]));
  }
  out.push(text.slice(last));
  return out.filter((n) => n !== "");
}

const LIST = /^(\s*)([-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/;
const BLOCK_START = /^(#{1,6}\s|```|>|\s*([-*+]|\d+[.)])\s|(-{3,}|\*{3,})\s*$|!\[\[)/;
function markdown(source) {
  const lines = String(source || "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (!line.trim()) i++;
    else if (line.startsWith("```")) {
      const code = [];
      for (i++; i < lines.length && !lines[i].startsWith("```"); i++) code.push(lines[i]);
      i++;
      out.push(h("pre", {}, h("code", {}, code.join("\n"))));
    } else if (/^#{1,6}\s/.test(line)) {
      const [, hashes, text] = line.match(/^(#{1,6})\s+(.*)$/);
      out.push(h("h" + Math.min(hashes.length + 1, 6), {}, ...inline(text)));
      i++;
    } else if (/^(-{3,}|\*{3,})\s*$/.test(line)) {
      out.push(h("hr"));
      i++;
    } else if (line.startsWith(">")) {
      const quote = [];
      for (; i < lines.length && lines[i].startsWith(">"); i++) quote.push(lines[i].replace(/^>\s?/, ""));
      out.push(h("blockquote", {}, ...markdown(quote.join("\n"))));
    } else if (/^!\[\[(bookmark|page):[^\]]+\]\]\s*$/.test(line.trim())) {
      const [, kind, id] = line.trim().match(/^!\[\[(\w+):([^\]|]+)/);
      out.push(h("div", { className: "embed" }, refLink(kind, decodeRef(id))));
      i++;
    } else if (LIST.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items = [];
      for (; i < lines.length && LIST.test(lines[i]); i++) items.push(h("li", {}, ...inline(lines[i].match(LIST)[3])));
      out.push(h(ordered ? "ol" : "ul", {}, items));
    } else {
      const para = [];
      for (; i < lines.length && lines[i].trim() && (!para.length || !BLOCK_START.test(lines[i])); i++) para.push(lines[i].trim());
      out.push(h("p", {}, ...inline(para.join(" "))));
    }
  }
  return out;
}

// ---- Formatting ----

const clock = (s) => {
  s = Math.floor(s);
  const pad = (n) => String(n).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
};
const day = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "");
const host = (url) => {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return "";
  }
};
const metaLine = (className, ...parts) => h("span", { className: "meta " + className }, parts.filter(Boolean).map((p) => h("span", {}, p)));
const titleOf = (b) => b.title || b.text?.split("\n")[0].slice(0, 140) || b.url || "Untitled";
const momentLink = (url, start) => {
  const u = safeUrl(url);
  if (!u || !/youtube\.com|youtu\.be|vimeo\.com/.test(u)) return null;
  const v = new URL(u);
  if (v.host.includes("vimeo")) v.hash = `t=${Math.floor(start)}s`;
  else v.searchParams.set("t", String(Math.floor(start)));
  return v.href;
};
function moment(url, m, video) {
  const time = clock(m.start);
  const href = momentLink(url, m.start);
  const seek = () => {
    video.currentTime = m.start;
    video.scrollIntoView({ block: "center" });
    video.play().catch(() => {});
  };
  const stamp = video
    ? h("button", { type: "button", className: "time", onclick: seek }, time)
    : href
      ? h("a", { href, target: "_blank", rel: "noreferrer noopener", className: "time" }, time)
      : h("span", { className: "time" }, time);
  return h("li", { className: "moment" }, stamp, h("span", {}, m.text));
}

// ---- State and routing ----

const state = { session: null, facets: { plugins: [], tags: [], collections: [] }, filters: { q: "", status: "inbox", plugin: "", collection: "", tag: "", view: "" }, views: [], pending: null };
const custom = () => state.facets.collections.filter((c) => c.custom);
const collectionName = (id) => state.facets.collections.find((c) => c.id === id)?.name || id;

function header(title, back) {
  return h(
    "header",
    { className: "bar" },
    back ? h("a", { className: "icon-btn", href: back, "aria-label": "Back" }, "‹") : h("span", { className: "brand" }, "Bookmarkio"),
    title && h("h1", { className: "bar-title" }, title),
    h(
      "nav",
      { className: "tabs" },
      h("a", { href: "#/", "aria-current": !location.hash.startsWith("#/notes") && !location.hash.startsWith("#/p/") ? "page" : null }, "Library"),
      h("a", { href: "#/notes", "aria-current": location.hash.startsWith("#/notes") || location.hash.startsWith("#/p/") ? "page" : null }, "Notes"),
    ),
    h("button", { className: "icon-btn", type: "button", "aria-label": "Account", onclick: account }, "⋯"),
  );
}
const fab = () => h("button", { className: "fab", type: "button", "aria-label": "Save a link", onclick: () => openSave() }, "+");

let renderId = 0;
async function route() {
  const id = ++renderId;
  const show = (...nodes) => id === renderId && app.replaceChildren(...nodes);
  if (location.hash.startsWith("#/reset/")) return show(resetPassword(location.hash.slice(8)));
  if (!state.session?.email) return show(signIn());
  const [, view, arg] = location.hash.match(/^#\/(\w*)\/?(.*)$/) || [];
  try {
    if (view === "b") await bookmarkView(decodeURIComponent(arg), show);
    else if (view === "notes") await notesView(show);
    else if (view === "p") await pageView(arg, show);
    else await libraryView(show);
  } catch (e) {
    if (e.status === 401) return boot();
    show(header("", "#/"), h("p", { className: "empty" }, e.message));
  }
}

// ---- Auth ----

function signIn() {
  const error = h("p", { className: "error", role: "alert" });
  const submit = async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const register = e.submitter?.value === "register";
    const data = Object.fromEntries(new FormData(form));
    error.textContent = "";
    for (const b of form.querySelectorAll("button")) b.disabled = true;
    try {
      await call("POST", register ? "/web/register" : "/web/login", { email: data.email, password: data.password });
      await boot();
    } catch (err) {
      error.textContent = err.message;
      for (const b of form.querySelectorAll("button")) b.disabled = false;
    }
  };
  return h(
    "section",
    { className: "auth" },
    h("div", { className: "mark", "aria-hidden": "true" }, "B"),
    h("h1", {}, "Bookmarkio"),
    h("p", { className: "muted" }, "Your library, everywhere."),
    h(
      "form",
      { className: "stack", onsubmit: submit },
      h("input", { name: "email", type: "email", required: true, placeholder: "Email", autocomplete: "username", "aria-label": "Email" }),
      h("input", { name: "password", type: "password", required: true, placeholder: "Password", autocomplete: "current-password", "aria-label": "Password" }),
      error,
      h("button", { className: "primary", type: "submit", value: "login" }, "Sign in"),
      state.session?.registrationOpen && h("button", { className: "ghost", type: "submit", value: "register" }, "Create account"),
      state.session?.passwordResetEnabled && h("button", { className: "ghost", type: "button", onclick: forgot }, "Forgot password?"),
    ),
  );
}

async function forgot(e) {
  const email = e.currentTarget.form.elements.email;
  if (!email.reportValidity()) return;
  await call("POST", "/v1/password-reset/request", { email: email.value.trim() })
    .then(() => toast("If that account exists, a reset link is on its way."), fail);
}

function resetPassword(token) {
  const error = h("p", { className: "error", role: "alert" });
  const submit = async (e) => {
    e.preventDefault();
    const button = e.currentTarget.querySelector("button");
    button.disabled = true;
    try {
      await call("POST", "/v1/password-reset/confirm", { token: decodeRef(token), newPassword: e.currentTarget.elements.password.value });
      toast("Password changed. Sign in with it.");
      location.hash = "#/";
    } catch (err) {
      error.textContent = err.message;
      button.disabled = false;
    }
  };
  return h(
    "section",
    { className: "auth" },
    h("h1", {}, "New password"),
    h("form", { className: "stack", onsubmit: submit }, h("input", { name: "password", type: "password", required: true, minLength: 10, placeholder: "New password", autocomplete: "new-password", "aria-label": "New password" }), error, h("button", { className: "primary", type: "submit" }, "Set password")),
  );
}

function account() {
  const bookmarklet = `javascript:location.href=${JSON.stringify(location.origin + "/save?url=")}+encodeURIComponent(location.href)+'&title='+encodeURIComponent(document.title)`;
  sheet(
    "Account",
    h("p", { className: "muted" }, state.session.email),
    h("h3", {}, "Save from any browser"),
    h("p", { className: "muted" }, "Drag to your bookmarks bar, or copy and paste it as a bookmark's address."),
    h("div", { className: "row" }, h("a", { className: "chip bookmarklet", href: bookmarklet, onclick: (e) => e.preventDefault() }, "Save to Bookmarkio"), h("button", { type: "button", className: "ghost", onclick: () => navigator.clipboard.writeText(bookmarklet).then(() => toast("Copied")) }, "Copy")),
    sharedList(),
    accountPanel(),
    h("button", { type: "button", className: "ghost danger", onclick: () => call("POST", "/web/logout", {}).then(() => (saveDialog.close(), boot()), fail) }, "Sign out"),
  );
}

const PLANS = { free: "Free", pro: "Pro", pro_plus: "Pro+" };
const size = (bytes) => (bytes >= 2 ** 30 ? `${+(bytes / 2 ** 30).toFixed(1)} GB` : `${Math.ceil(bytes / 2 ** 20)} MB`);
const usage = (used, limit) => (limit == null ? `${used}` : `${used} of ${limit}`);

// A password form folded into a disclosure; the server checks the current password.
function passwordAction(label, button, fields, send, className = "") {
  const error = h("p", { className: "error", role: "alert" });
  const submit = async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    form.querySelector("button").disabled = true;
    error.textContent = "";
    try {
      await send(Object.fromEntries(new FormData(form)));
      form.reset();
      form.parentElement.open = false;
    } catch (err) {
      error.textContent = err.message;
    }
    form.querySelector("button").disabled = false;
  };
  return h("details", {}, h("summary", { className }, label), h("form", { className: "stack", onsubmit: submit }, fields, error, h("button", { className: className ? "ghost danger" : "primary", type: "submit" }, button)));
}

// Plan, usage and account controls; empty on a server too old to report them.
function accountPanel() {
  const panel = h("div", { className: "stack" });
  const password = (name, placeholder, autocomplete) => h("input", { name, type: "password", required: true, minLength: name === "newPassword" ? 10 : null, placeholder, autocomplete, "aria-label": placeholder });
  call("GET", "/v1/account")
    .then((a) => {
      const paid = a.plan !== "free";
      const trial = a.trialEndsAt > Date.now() && `Trial until ${day(a.trialEndsAt)}`;
      const canBill = paid ? a.portalEnabled : a.checkoutEnabled;
      const billing = (e) => {
        e.currentTarget.disabled = true;
        call("POST", `/v1/billing/${paid ? "portal" : "checkout"}`, { plan: "pro" })
          .then(({ url }) => (safeUrl(url) ? location.assign(safeUrl(url)) : fail(new Error("Billing is unavailable"))), fail)
          .finally(() => (e.target.disabled = false));
      };
      const line = (label, value) => h("div", { className: "row" }, h("span", { className: "grow" }, label), h("span", { className: "muted" }, value));
      panel.replaceChildren(...[
        h("h3", {}, a.billingEnabled ? "Plan" : "Usage"),
        a.billingEnabled && h("div", { className: "row" }, h("span", { className: "grow" }, PLANS[a.plan], trial && h("span", { className: "muted" }, " " + trial)), canBill && h("button", { type: "button", className: paid ? "ghost small" : "primary small", onclick: billing }, paid ? "Manage billing" : "Upgrade")),
        line("Storage", usage(size(a.storageBytes), a.storageLimitBytes == null ? null : size(a.storageLimitBytes))),
        line("Public links", usage(a.shareCount, a.shareLimit)),
        passwordAction("Change password", "Change password", [password("password", "Current password", "current-password"), password("newPassword", "New password", "new-password")], (body) => call("POST", "/v1/password", body).then(() => call("POST", "/web/login", { email: state.session.email, password: body.newPassword })).then(() => toast("Password changed"))),
        passwordAction(
          "Delete account",
          "Delete everything",
          [h("p", { className: "muted" }, "Deletes your synced bookmarks, notes, files and public links from this server. Devices keep their own copies."), password("password", "Current password", "current-password")],
          (body) => call("DELETE", "/v1/account", body).then(() => (saveDialog.close(), boot())),
          "danger",
        ),
      ].filter(Boolean));
    })
    .catch(() => {});
  return panel;
}

// ---- Sheet (save, account) ----

function sheet(title, ...children) {
  saveDialog.replaceChildren(h("div", { className: "sheet" }, h("div", { className: "sheet-head" }, h("h2", { id: "save-title" }, title), h("button", { type: "button", className: "icon-btn", "aria-label": "Close", onclick: () => saveDialog.close() }, "×")), ...children));
  if (!saveDialog.open) saveDialog.showModal();
}
saveDialog.addEventListener("click", (e) => e.target === saveDialog && saveDialog.close());

function openSave(prefill = {}) {
  const error = h("p", { className: "error", role: "alert" });
  const submit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget));
    const button = e.currentTarget.querySelector("button[type=submit]");
    button.disabled = true;
    try {
      const tags = f.tags.split(",").map((t) => t.trim()).filter(Boolean);
      const { id } = await call("POST", "/v1/library/bookmarks", { url: f.url.trim(), title: f.title.trim() || undefined, note: f.note.trim() || undefined, tags: tags.length ? tags : undefined, collection: f.collection || undefined });
      saveDialog.close();
      toast("Saved");
      library.key = "";
      await loadFacets();
      location.hash = `#/b/${encodeURIComponent(id)}`;
      route();
    } catch (err) {
      error.textContent = err.message;
      button.disabled = false;
    }
  };
  sheet(
    "Save a link",
    h(
      "form",
      { className: "stack", onsubmit: submit },
      h("input", { name: "url", type: "url", required: true, placeholder: "https://", value: prefill.url || "", "aria-label": "URL", autofocus: !prefill.url }),
      h("input", { name: "title", placeholder: "Title (optional)", value: prefill.title || "", "aria-label": "Title" }),
      h("textarea", { name: "note", rows: 3, placeholder: "Note", "aria-label": "Note" }),
      h("input", { name: "tags", placeholder: "Tags, comma separated", "aria-label": "Tags", autocapitalize: "none" }),
      custom().length > 0 && h("select", { name: "collection", "aria-label": "Collection" }, h("option", { value: "" }, "No collection"), custom().map((c) => h("option", { value: c.id }, c.name))),
      error,
      h("button", { className: "primary", type: "submit" }, "Save"),
    ),
  );
}

// ---- Sharing ----

const shareUrl = (s) => new URL(s.url, location.origin).href;
const shareName = (s) =>
  s.title || (s.kind === "source" ? s.collection : s.kind === "custom" ? collectionName(s.targetId) : titles.get(`page:${s.targetId}`) || "Page");
const sameShare = (s, t) => (t.kind === "source" ? s.kind === "source" && s.plugin === t.plugin && s.collection === t.collection : s.kind === t.kind && s.targetId === t.targetId);
// Private by its own flag or a parent folder's, the same rule as the desktop.
const isPrivate = (id) => {
  for (let p = pages.find((x) => x.id === id); p; p = pages.find((x) => x.id === p.parentId)) if (p.private) return true;
  return false;
};

function sharedList() {
  const list = h("div", { className: "stack" });
  call("GET", "/v1/shares")
    .then(({ shares }) => list.replaceChildren(...(shares.length ? [h("h3", {}, "Shared")] : []), ...shares.map((s) => h("div", { className: "row" }, h("span", { className: "grow" }, shareName(s)), h("button", { type: "button", className: "chip", onclick: () => openShare({ kind: s.kind, plugin: s.plugin, collection: s.collection, targetId: s.targetId }, shareName(s)).catch(fail) }, "Edit")))))
    .catch(fail);
  return list;
}

// Share…: what goes public, its page details, and publishing or revoking the link.
async function openShare(target, name, count) {
  const { shares } = await call("GET", "/v1/shares");
  let share = shares.find((s) => sameShare(s, target));
  const error = h("p", { className: "error", role: "alert" });
  const field = (key, label, props = {}) => h("label", { className: "field" }, label, h(props.rows ? "textarea" : "input", { name: key, value: share?.[key] || "", ...props }));
  const notes = h("input", { type: "checkbox", name: "includeNotes", checked: !!share?.includeNotes });
  const actions = h("div", { className: "row end" });
  const form = h(
    "form",
    { className: "stack", onsubmit: (e) => (e.preventDefault(), send(share ? "PATCH" : "POST")) },
    field("title", "Title", { placeholder: name, maxLength: 256 }),
    field("description", "Description", { rows: 3, maxLength: 2048, placeholder: "A line about what this is" }),
    field("slug", "Address", { placeholder: "random", pattern: "[a-z0-9]+(-[a-z0-9]+)*", title: "Lowercase letters, numbers and hyphens", maxLength: 80, autocapitalize: "none" }),
    h("label", { className: "check" }, notes, "Include my bookmark notes"),
    error,
    actions,
  );
  const paint = () => {
    const what = target.kind === "page" ? "This page and the bookmarks it embeds" : `${count ?? "All"} ${count === 1 ? "bookmark" : "bookmarks"}, with titles, links, previews and excerpts`;
    sheet(
      `Share “${name}”`,
      h("p", { className: "muted" }, `${what} will be public to anyone with the link. Bookmark notes are ${notes.checked ? "included" : "left out"}${target.kind === "page" ? "; private pages stay hidden" : ""}.`),
      share && h("div", { className: "row" }, h("a", { className: "chip grow", href: shareUrl(share), target: "_blank", rel: "noreferrer noopener" }, shareUrl(share).replace(/^https?:\/\//, "")), h("button", { type: "button", className: "chip", onclick: () => navigator.clipboard.writeText(shareUrl(share)).then(() => toast("Copied"), fail) }, "Copy")),
      form,
    );
    actions.replaceChildren(share ? h("button", { type: "button", className: "ghost danger", onclick: () => send("DELETE") }, "Stop sharing") : "", h("button", { type: "submit", className: "primary" }, share ? "Save" : "Publish"));
  };
  notes.addEventListener("change", paint);
  const send = async (method) => {
    const body = { ...Object.fromEntries(new FormData(form)), includeNotes: notes.checked };
    error.textContent = "";
    for (const b of saveDialog.querySelectorAll("button")) b.disabled = true;
    try {
      if (method === "POST") share = await call("POST", "/v1/shares", { ...target, ...body });
      else if (method === "PATCH") share = await call("PATCH", "/v1/shares/" + encodeURIComponent(share.id), body);
      else share = void (await call("DELETE", "/v1/shares/" + encodeURIComponent(share.id), {}));
    } catch (e) {
      error.textContent = e.message;
    }
    paint();
  };
  paint();
}

// ---- Library ----

let library = { items: [], total: 0, key: "" };
async function libraryView(show) {
  const f = state.filters;
  const key = query(f);
  if (library.key !== key) library = { items: [], total: 0, key };
  if (!library.items.length) Object.assign(library, await fetchPage(0));

  const list = h("ul", { className: "list" });
  const more = h("button", { type: "button", className: "ghost more", onclick: async () => {
    more.disabled = true;
    const page = await fetchPage(library.items.length).catch(fail);
    if (page) {
      library.items.push(...page.items);
      library.total = page.total;
    }
    fill();
  } }, "Load more");
  const fill = () => {
    list.replaceChildren(...library.items.map(row));
    more.hidden = library.items.length >= library.total;
    more.disabled = false;
    count.textContent = `${library.total} ${library.total === 1 ? "bookmark" : "bookmarks"}`;
  };
  const count = h("p", { className: "count muted" });
  const set = (k) => (e) => {
    f[k] = e.target.value;
    route();
  };
  const select = (k, label, options) => h("select", { "aria-label": label, onchange: set(k), className: f[k] ? "chip active" : "chip" }, h("option", { value: "" }, label), options.map(([v, t]) => h("option", { value: v, selected: f[k] === v }, t)));
  let typing;
  const search = h("input", { type: "search", placeholder: "Search", value: f.q, "aria-label": "Search", enterkeyhint: "search", oninput: (e) => {
    clearTimeout(typing);
    typing = setTimeout(() => {
      f.q = e.target.value;
      route().then(() => {
        const s = app.querySelector("input[type=search]");
        s?.focus();
        s?.setSelectionRange(s.value.length, s.value.length);
      });
    }, 250);
  } });
  fill();
  show(
    header(),
    h(
      "div",
      { className: "page" },
      state.views.length > 0 && h("div", { className: "filters", role: "group", "aria-label": "Smart views" }, state.views.map((v) =>
        h("button", { type: "button", className: f.view === v.id ? "chip active" : "chip", "aria-pressed": String(f.view === v.id), onclick: () => ((f.view = f.view === v.id ? "" : v.id), route()) }, v.name, h("span", { className: "muted" }, ` ${v.count}`)),
      )),
      !f.view && search,
      !f.view && h(
        "div",
        { className: "filters" },
        h("div", { className: "seg", role: "group", "aria-label": "Status" }, [["inbox", "Inbox"], ["archive", "Archive"], ["", "All"]].map(([v, t]) => h("button", { type: "button", "aria-pressed": String(f.status === v), onclick: () => ((f.status = v), route()) }, t))),
        select("plugin", "Source", state.facets.plugins.map((p) => [p, p])),
        state.facets.collections.length > 0 && select("collection", "Collection", state.facets.collections.map((c) => [c.id, c.name])),
        state.facets.tags.length > 0 && select("tag", "Tag", state.facets.tags.map((t) => [t, "#" + t])),
      ),
      h("div", { className: "row" }, count, !f.view && shareTarget() && h("button", { type: "button", className: "chip", onclick: () => shareView().catch(fail) }, "Share…")),
      library.items.length ? list : h("p", { className: "empty" }, f.q ? "Nothing matches." : "Nothing here yet."),
      more,
    ),
    fab(),
  );
}
// A custom collection is shared by id; a source collection needs its platform too.
function shareTarget() {
  const { plugin, collection } = state.filters;
  const c = state.facets.collections.find((x) => x.id === collection);
  if (c?.custom) return { kind: "custom", targetId: c.id };
  if (c && plugin) return { kind: "source", plugin, collection };
}
async function shareView() {
  const target = shareTarget();
  const { total } = await call("GET", "/v1/library/bookmarks?" + query({ plugin: target.plugin, collection: state.filters.collection, limit: 1 }));
  await openShare(target, collectionName(state.filters.collection), total);
}
// A smart view is the desktop's saved search, run by the server; the filters here don't add to it.
const fetchPage = (offset) => call("GET", "/v1/library/bookmarks?" + query({ ...(state.filters.view ? { view: state.filters.view } : state.filters), offset: offset || null }));

function row(b) {
  return h(
    "li",
    {},
    h(
      "a",
      { className: b.thumbnail ? "item has-thumb" : "item", href: `#/b/${encodeURIComponent(b.id)}` },
      safeUrl(b.thumbnail, true) && h("img", { className: "thumb", src: safeUrl(b.thumbnail, true), alt: "", loading: "lazy" }),
      h("span", { className: "item-title" }, b.hasArticle && h("span", { className: "badge", title: "Archived article" }, "Reader"), titleOf(b)),
      b.title && b.text && h("span", { className: "item-text" }, b.text.slice(0, 220)),
      metaLine("item-meta", b.author, host(b.url), day(b.savedAt)),
      (b.tags.length > 0 || b.customCollections.length > 0) && h("span", { className: "item-tags" }, b.customCollections.map((c) => h("span", { className: "chip small" }, collectionName(c))), b.tags.map((t) => h("span", { className: "chip small" }, "#" + t))),
    ),
    b.moments?.length > 0 && h("ul", { className: "moments" }, b.moments.slice(0, 3).map((m) => moment(b.url, m))),
  );
}

// ---- Bookmark detail ----

async function bookmarkView(id, show) {
  const b = await call("GET", "/v1/library/bookmark?" + query({ id }));
  titles.set(`bookmark:${id}`, titleOf(b));
  const patch = async (body) => {
    try {
      await call("PATCH", "/v1/library/bookmark?" + query({ id }), body);
      library.key = "";
      await loadFacets();
      await route();
    } catch (e) {
      fail(e);
    }
  };
  for (const a of b.attachments || []) if (a.href) localMedia.set(a.url, a.href);
  const pdfFile = b.pdf && b.attachments.find((a) => a.type === "other" && a.href)?.href;
  let video = null;
  const media = b.attachments?.map((a) => {
    const src = safeUrl(a.href || a.url, true);
    if (!src || src === pdfFile) return null;
    if (a.type === "image") return h("a", { href: src, target: "_blank", rel: "noreferrer noopener" }, h("img", { src, alt: "", loading: "lazy" }));
    if (a.type === "video") {
      if (!a.href) return null;
      const player = h("video", { src, controls: true, preload: "metadata", playsinline: true });
      video ??= player;
      return player;
    }
    return link(src, "Attachment");
  });

  const tagInput = h("input", { placeholder: "Add tag", "aria-label": "Add tag", autocapitalize: "none", enterkeyhint: "done" });
  const addTag = (e) => {
    e.preventDefault();
    const t = tagInput.value.trim().replace(/^#/, "");
    if (t) patch({ addTags: [t] });
  };

  show(
    header("", "#/"),
    h(
      "article",
      { className: "page detail" },
      h("h1", {}, titleOf(b)),
      metaLine("muted", b.author, b.plugin, day(b.savedAt)),
      h(
        "div",
        { className: "row" },
        safeUrl(b.url) && h("a", { className: "chip", href: safeUrl(b.url), target: "_blank", rel: "noreferrer noopener" }, `Open ${host(b.url) || "original"} ↗`),
        h("button", { type: "button", className: "chip", onclick: () => patch({ archived: !b.archived }) }, b.archived ? "Move to inbox" : "Archive"),
      ),
      b.title && b.text && h("p", { className: "text" }, b.text),
      !b.title && b.text && b.text !== titleOf(b) && h("p", { className: "text" }, b.text),
      media?.some(Boolean) && h("div", { className: "media" }, media),

      h("section", { className: "card" },
        h("h2", {}, "Tags"),
        h("div", { className: "row" }, b.tags.map((t) => h("button", { type: "button", className: "chip", "aria-label": `Remove tag ${t}`, onclick: () => patch({ removeTags: [t] }) }, "#" + t + "  ×")), h("form", { className: "inline-form", onsubmit: addTag }, tagInput)),
        custom().length > 0 && h("h2", {}, "Collections"),
        h("div", { className: "row" }, custom().map((c) => {
          const on = b.customCollections.includes(c.id);
          return h("button", { type: "button", className: on ? "chip active" : "chip", "aria-pressed": String(on), onclick: () => patch(on ? { removeCollections: [c.id] } : { addCollections: [c.id] }) }, c.name);
        })),
        h("h2", {}, "Note"),
        noteEditor(b, patch),
      ),

      b.article && h("section", { className: "reader" },
        metaLine("muted", b.article.siteName, b.article.byline, b.article.readingMinutes && `${b.article.readingMinutes} min read`),
        h("div", { className: "prose" }, markdown(b.article.markdown)),
      ),
      pdfFile && h("section", { className: "reader" }, h("iframe", { className: "pdf-frame", src: pdfFile, title: "PDF", loading: "lazy" }), h("a", { className: "chip", href: pdfFile, download: "" }, "Download PDF")),
      b.pdf?.text && h("section", { className: "reader" }, h("h2", {}, `PDF text${b.pdf.pages ? `, ${b.pdf.pages} ${b.pdf.pages === 1 ? "page" : "pages"}` : ""}`), h("div", { className: "prose pdf" }, b.pdf.text.split(/\n{2,}/).map((p) => h("p", {}, p)))),
      b.pdf && !b.pdf.text && h("p", { className: "muted" }, b.pdf.status === "no-text" ? "This PDF has no text layer." : "PDF text unavailable."),
      b.transcript?.length > 0 && h("section", { className: "reader" }, h("h2", {}, "Transcript"), h("ul", { className: "moments transcript" }, b.transcript.map((m) => moment(b.url, m, video)))),
    ),
  );
}

// A draft survives a 409: the base moves to the server's text, the textarea keeps what was typed.
function noteEditor(b, patch) {
  let base = b.note || "";
  const status = h("p", { className: "muted small", role: "status" });
  const area = h("textarea", { rows: 4, value: base, placeholder: "Write a note", "aria-label": "Note" });
  const save = h("button", { type: "button", className: "primary small", onclick: async () => {
    save.disabled = true;
    try {
      const note = area.value;
      await call("PATCH", "/v1/library/bookmark?" + query({ id: b.id }), { note, baseNote: base });
      base = note;
      status.textContent = area.value === note ? "Saved" : "Unsaved changes";
    } catch (e) {
      if (e.status !== 409) return fail(e), (save.disabled = false);
      const fresh = await call("GET", "/v1/library/bookmark?" + query({ id: b.id })).catch(() => null);
      if (fresh) base = fresh.note || "";
      status.textContent = "Changed on another device. Your draft is kept; save again to replace it.";
    }
    save.disabled = false;
  } }, "Save note");
  return h("div", { className: "stack" }, area, h("div", { className: "row end" }, status, save));
}

// ---- Notes ----

let pages = [];
async function loadPages() {
  const all = [];
  for (let total = 1; all.length < total; ) {
    const page = await call("GET", "/v1/library/pages?" + query({ limit: 200, offset: all.length || null }));
    if (!page.items.length) break;
    all.push(...page.items);
    total = page.total;
  }
  pages = all;
  for (const p of pages) titles.set(`page:${p.id}`, p.title || "Untitled");
}
async function newPage(parentId) {
  try {
    const { id } = await call("POST", "/v1/library/pages", { title: "", markdown: "", parentId });
    location.hash = `#/p/${encodeURIComponent(id)}?edit`;
  } catch (e) {
    fail(e);
  }
}
function tree(parentId) {
  const kids = pages.filter((p) => (p.parentId || null) === (parentId || null)).sort((a, b) => a.position - b.position);
  if (!kids.length) return null;
  return h("ul", { className: "tree" }, kids.map((p) => h("li", {}, p.kind === "folder" ? h("span", { className: "node folder" }, (p.icon || "▸") + " " + (p.title || "Untitled")) : h("a", { className: "node", href: `#/p/${encodeURIComponent(p.id)}` }, h("span", {}, (p.icon ? p.icon + " " : "") + (p.title || "Untitled")), p.excerpt && h("span", { className: "item-text" }, p.excerpt)), tree(p.id))));
}
async function notesView(show) {
  let q = "";
  let typing;
  await loadPages();
  const body = h("div");
  const fill = async (offset = 0) => {
    if (!q) return body.replaceChildren(tree(null) || h("p", { className: "empty" }, "No notes yet."));
    const { items, total } = await call("GET", "/v1/library/pages?" + query({ q, offset: offset || null }));
    const rows = items.map((p) => h("li", {}, h("a", { className: "item", href: `#/p/${encodeURIComponent(p.id)}` }, h("span", { className: "item-title" }, p.title || "Untitled"), h("span", { className: "item-text" }, p.excerpt))));
    const list = offset ? body.querySelector(".list") : h("ul", { className: "list" });
    list.append(...rows);
    const more = offset + items.length < total && h("button", { type: "button", className: "ghost more", onclick: () => fill(offset + items.length).catch(fail) }, "Load more");
    body.replaceChildren(list.children.length ? list : h("p", { className: "empty" }, "Nothing matches."), more || "");
  };
  await fill();
  show(
    header(),
    h(
      "div",
      { className: "page" },
      h("div", { className: "row" }, h("input", { type: "search", placeholder: "Search notes", "aria-label": "Search notes", oninput: (e) => {
        clearTimeout(typing);
        typing = setTimeout(() => ((q = e.target.value), fill().catch(fail)), 250);
      } }), h("button", { type: "button", className: "primary", onclick: () => newPage() }, "New note")),
      body,
    ),
    fab(),
  );
}

async function pageView(arg, show) {
  const [raw, mode] = arg.split("?");
  const id = decodeURIComponent(raw);
  const p = await call("GET", "/v1/library/page?" + query({ id }));
  if (!pages.length) await loadPages().catch(() => {});
  titles.set(`page:${id}`, p.title || "Untitled");
  let base = p.markdown || "";
  let baseTitle = p.title;
  let editing = mode === "edit";
  const status = h("p", { className: "muted small", role: "status" });
  const title = h("input", { className: "title-input", value: p.title, placeholder: "Untitled", "aria-label": "Title" });
  const area = h("textarea", { className: "editor", value: base, placeholder: "Write in markdown. Link notes with [[page:id]].", "aria-label": "Note text" });
  const preview = h("div", { className: "prose" });
  const toggle = h("button", { type: "button", className: "chip" });
  const save = h("button", { type: "button", className: "primary small", onclick: async () => {
    save.disabled = true;
    try {
      const name = title.value, markdown = area.value;
      const renamed = name !== baseTitle ? { title: name, baseTitle } : {};
      await call("PATCH", "/v1/library/page?" + query({ id }), { ...renamed, markdown, baseMarkdown: base });
      base = markdown;
      baseTitle = name;
      titles.set(`page:${id}`, name || "Untitled");
      status.textContent = area.value === markdown && title.value === name ? "Saved" : "Unsaved changes";
    } catch (e) {
      if (e.status !== 409) fail(e);
      else {
        const fresh = await call("GET", "/v1/library/page?" + query({ id })).catch(() => null);
        if (fresh) {
          base = fresh.markdown || "";
          baseTitle = fresh.title;
        }
        status.textContent = "Changed on another device. Your draft is kept; save again to replace it.";
      }
    }
    save.disabled = false;
  } }, "Save");
  const paint = () => {
    toggle.textContent = editing ? "Preview" : "Edit";
    area.hidden = !editing;
    preview.hidden = editing;
    title.readOnly = !editing;
    preview.replaceChildren(...(area.value.trim() ? markdown(area.value) : [h("p", { className: "muted" }, "Empty note.")]));
  };
  toggle.addEventListener("click", () => ((editing = !editing), paint()));
  paint();
  const children = p.kind === "folder" || pages.some((c) => c.parentId === id) ? tree(id) : null;
  show(
    header("", "#/notes"),
    h(
      "article",
      { className: "page detail" },
      title,
      h("div", { className: "row" }, p.kind !== "folder" && toggle, p.kind !== "folder" && save, h("button", { type: "button", className: "chip", onclick: () => newPage(id) }, "Add sub-note"), h("button", { type: "button", className: "chip", disabled: isPrivate(id), onclick: () => openShare({ kind: "page", targetId: id }, p.title || "Untitled").catch(fail) }, "Share…"), status),
      isPrivate(id) && h("p", { className: "muted small" }, "Private pages, and pages in a private folder, can't be shared."),
      p.kind !== "folder" && area,
      p.kind !== "folder" && preview,
      children && h("section", {}, h("h2", {}, "Inside"), children),
    ),
  );
}

// ---- Boot ----

async function loadFacets() {
  [state.facets, state.views] = await Promise.all([call("GET", "/v1/library/facets"), call("GET", "/v1/views")]);
}
async function boot() {
  const previous = state.session?.email;
  state.session = await call("GET", "/web/session").catch(() => ({ email: null, registrationOpen: false }));
  if (state.session.email !== previous) {
    epoch++;
    pages = [];
    titles.clear();
    localMedia.clear();
    state.facets = { plugins: [], tags: [], collections: [] };
    state.filters = { q: "", status: "inbox", plugin: "", collection: "", tag: "", view: "" };
    state.views = [];
  }
  if (state.session.email) await loadFacets().catch(fail);
  library.key = "";
  await route();
  if (state.session.email && state.pending) {
    openSave(state.pending);
    state.pending = null;
  }
}

if (location.pathname === "/save") {
  const params = new URLSearchParams(location.search);
  // Android shares often put the link in text rather than url.
  const url = params.get("url") || params.get("text")?.match(/https?:\/\/\S+/)?.[0] || "";
  state.pending = { url, title: params.get("title") || "" };
  history.replaceState(null, "", "/");
}
addEventListener("hashchange", route);
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
boot();
