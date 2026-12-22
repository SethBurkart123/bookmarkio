import { Popover } from "@base-ui/react/popover";
import { SmilePlusIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { CLOSE } from "../../src/collab/close.ts";
import { canEdit, ROLE_LABEL, type LinkedPage, type Page, type ShareRole } from "../../src/contracts.ts";
import { api } from "../api.ts";
import { navigate } from "../url.ts";
import { Backlinks, PageIcon } from "./backlinks.tsx";
import { Database } from "./database/database.tsx";
import { RowProperties } from "./database/properties.tsx";
import { Editor, focusEnd } from "./editor.tsx";
import { useLive } from "./live.ts";
import { PresenceBar } from "./presence.tsx";
import { created, NEW, openPage, pageTitle, usePages } from "./pages.ts";
import { PageLinkContext } from "./references.tsx";
import { draft, flush, loaded, pending, revision } from "./save.ts";
import { cn } from "@/lib/utils";

const EMOJI = "📄 📝 📌 📎 📚 📖 🔖 🗂️ 🗒️ 📅 ✅ ⭐ 💡 🔥 🚀 🎯 🧠 💬 ❤️ 🎨 🎵 🎬 📷 🌱 🌍 🏠 💼 💰 📈 🛠️ ⚙️ 🧪 🔬 🎓 ✏️ 🍳 ✈️ 🏃 🎮 🐛".split(" ");

/** A page in the main panel: icon, title and document (`Pane` opens a referenced bookmark beside it). */
/** onGone: what happens when the page is missing or can't be read; by default the notes list opens (a peek closes itself instead). */
export function PageView({ id, onGone }: { id: string; onGone?: () => void }) {
  return id.includes("/") ? <SharedPageView address={id} onGone={onGone} /> : <OwnPageView id={id} onGone={onGone} />;
}

type SharedInfo = { title: string; owner: string; role: ShareRole; kind?: string; url: string; children?: LinkedPage["children"] };
/** A shared page's title, its owner and this person's role, from the server's one source: what its link opens, or its share panel as they see it. */
async function sharedInfo(address: string): Promise<SharedInfo> {
  const [owner = "", id = ""] = address.split("/");
  if (owner === "link") {
    const { page, owner: by, role, children, url } = await api("GET /api/links/:id", { id: address.slice("link/".length) });
    return { title: page.title, owner: by.name, role, kind: page.kind, url, children };
  }
  const panel = await api("GET /api/device-sync/page-access/:owner/:id", { owner, id });
  return { title: panel.page.title, owner: panel.owner.name || panel.owner.email, role: panel.you.role, kind: panel.page.kind, url: panel.pageUrl };
}

/** A page of someone else's: `<owner>/<page>`, shared with this person, or `link/<token>[/<page>]`, opened by its link. Its live document only. */
export function SharedPageView({ address, onGone }: { address: string; onGone?: () => void }) {
  const gone = () => (onGone ? onGone() : openPage());
  const [info, setInfo] = useState<SharedInfo>();
  const reload = useRef(() => {});
  useEffect(() => {
    let first = true;
    const load = (reload.current = () =>
      void sharedInfo(address).then(
        (next) => {
          setInfo(next);
          first = false;
        },
        // No longer shared with this person. A link's first answer may also just be late: it is asked for again.
        (e: { status?: number }) => (e.status === 404 || e.status === 410 || (first && !address.startsWith("link/"))) && gone(),
      ));
    load();
    // The owner can change this person's role at any time: the editor follows within a few seconds.
    const timer = setInterval(load, 15_000);
    window.addEventListener("focus", load);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", load);
    };
  }, [address]);
  // A database or a folder has no document of its own: its rows and pages show on the server's page for it.
  const live = useLive(info && !info.kind ? address : undefined);
  useEffect(() => {
    if (!live) return;
    const closed = (event: CloseEvent | null) => event?.code === CLOSE.accessChanged && reload.current();
    live.provider.on("connection-close", closed);
    return () => live.provider.off("connection-close", closed);
  }, [live?.provider]);
  useEffect(() => void (info && (document.title = info.title || "Untitled")), [info?.title]);
  if (!info) return null;
  return (
    <div className="h-full min-w-0 overflow-y-auto overscroll-contain">
      {live && <PresenceBar live={live} className="sticky top-0 z-10 float-right me-4 mt-3 h-9 rounded-full bg-background/80 px-1.5 backdrop-blur-sm" />}
      <div className="mx-auto min-h-full max-w-180 px-6 pt-14 pb-32 sm:px-12 sm:pt-16">
        <p className="mb-2 text-muted-foreground text-sm">
          {info.owner}'s page · {ROLE_LABEL[info.role]}
          {/* A link opened in an iPhone or iPad browser, not already inside the app. */}
          {address.startsWith("link/") && !("bookmarkio" in window) && CSS.supports("-webkit-touch-callout", "none") && (
            <>
              {" · "}
              <a href={"bookmarkio://open?url=" + encodeURIComponent(info.url)} className="font-medium text-foreground underline underline-offset-2">
                Open in the app
              </a>
            </>
          )}
        </p>
        <h1 className="font-bold text-[40px] text-foreground leading-[1.15] tracking-tight">{info.title || "Untitled"}</h1>
        {info.kind ? (
          <p className="mt-6 text-muted-foreground text-sm">
            {info.kind === "database" ? "This database's rows" : "The pages in this folder"} show on its page on the server.{" "}
            <a href={info.url} target="_blank" rel="noreferrer" className="font-medium text-foreground underline underline-offset-2">
              Open it in your browser
            </a>
          </p>
        ) : (
          <PageLinkContext value={address.startsWith("link/") ? address.slice("link/".length) : ""}>
            <div className="mt-4">{live && <Editor key={live.doc.guid} live={live} value="" docKey={address} onChange={() => {}} editable={canEdit(info.role)} placeholder="Write, or press / for commands" />}</div>
          </PageLinkContext>
        )}
        {!!info.children?.length && (
          <nav aria-label="Pages inside" className="mt-10 border-t pt-4">
            {info.children.map((child) => (
              <button
                key={child.id}
                type="button"
                className="flex w-full items-center gap-2 rounded-md px-1 py-1 text-start font-medium outline-none transition-colors hover:bg-accent focus-visible:bg-accent"
                onClick={() => openPage([...address.split("/").slice(0, 2), child.id].join("/"))}
              >
                <PageIcon page={child} className="size-5" />
                <span className="truncate">{pageTitle(child)}</span>
              </button>
            ))}
          </nav>
        )}
      </div>
    </div>
  );
}

function OwnPageView({ id, onGone }: { id: string; onGone?: () => void }) {
  const gone = () => (onGone ? onGone() : openPage());
  const pages = usePages();
  const [page, setPage] = useState<Page>();
  const [title, setTitle] = useState("");
  const [known, setKnown] = useState(""); // updatedAt of the copy this view last loaded or saved
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const summary = pages?.find((p) => p.id === id);
  const seen = useRef<string>(undefined); // the page id once the live list has it, so a late "created" event is not a deletion
  const loads = useRef(0);
  const made = useRef<string>(undefined); // the page this view created, until it has something in it
  const text = useRef({ title: "", markdown: "" }); // what this view has typed
  const typed = useRef<Record<string, string>>({}); // what was typed into a NEW page before the server made it
  const key = `page:${id}`;
  // A made page's text is a live document, shared with this person's other devices and anyone they share it with.
  const live = useLive(id !== NEW && page?.id === id && !page.kind ? id : undefined);

  // fresh: this view has nothing yet, so unsaved edits are laid over the server's copy. Otherwise a copy that
  // started loading before an edit, or arrives while one is unsaved, is dropped: the edits win.
  const load = (fresh: boolean) => {
    const n = ++loads.current;
    const edit = revision(key);
    return api("GET /api/pages/:id", { id }).then(
      (p) => {
        const mine = pending(key);
        if (n !== loads.current || (!fresh && (mine || revision(key) !== edit))) return;
        loaded(key, { title: p.title, markdown: p.markdown }, p.revision ?? 0);
        setPage({ ...p, ...mine });
        setKnown(p.updatedAt);
        if (fresh || document.activeElement !== titleRef.current) setTitle(mine?.title ?? p.title);
      },
      () => n === loads.current && gone(),
    );
  };

  // The server's page for a NEW one is blank: it takes the id and address, and what was typed meanwhile is saved to it.
  const adopt = (p: Page) => {
    made.current = p.id;
    loaded(`page:${p.id}`, { title: p.title, markdown: p.markdown }, p.revision ?? 0);
    if (Object.keys(typed.current).length) {
      save(p.id, typed.current);
      void flush(`page:${p.id}`); // before the live document opens, so it starts from what was typed
    }
    setPage({ ...p, ...pending(`page:${p.id}`) });
    setKnown(p.updatedAt);
    navigate({ page: p.id }, "replace");
  };

  useEffect(() => {
    // A NEW page shows blank at once, so typing lands in it while the server makes it. Once made, it keeps its view.
    if (id === NEW) {
      const n = ++loads.current;
      typed.current = {};
      text.current = { title: "", markdown: "" };
      setPage({ id, title: "", markdown: "", position: 0, createdAt: "", updatedAt: "" });
      setTitle("");
      setKnown("");
      (created?.page ?? Promise.reject()).then(
        (p) => n === loads.current && adopt(p),
        () => n === loads.current && openPage(),
      );
    } else if (page?.id !== id) {
      setPage(undefined);
      setKnown("");
      void load(true);
    }
    // Our own save: what this view has is now that copy, and a newer edit elsewhere that waited on it is taken next.
    const saved = (e: Event) => {
      const { detail } = e as CustomEvent<{ key: string; value: Page }>;
      if (detail.key === key) setKnown(detail.value.updatedAt);
    };
    addEventListener("bookmarkest:saved", saved);
    return () => {
      loads.current++;
      removeEventListener("bookmarkest:saved", saved);
      // Leaving a page made here that is still blank deletes it (leaving NEW is only its change of address).
      if (id !== NEW && made.current === id && !text.current.title && !text.current.markdown) void flush(key).then(() => api("DELETE /api/pages/:id", { id })).catch(() => {});
      else void flush(key);
    };
  }, [id]);

  // Another window's edit: take it only when nothing here is unsaved and it is newer than what this view has.
  useEffect(() => {
    if (summary) seen.current = id;
    else if (seen.current === id) return gone(); // deleted elsewhere
    if (!summary || !known || summary.updatedAt <= known || pending(key)) return;
    void load(false);
  }, [summary?.updatedAt, known]);

  const save = (at: string, patch: Record<string, string>) => draft(`page:${at}`, `/api/pages/${encodeURIComponent(at)}`, patch);
  const change = (field: "title" | "markdown", value: string) => {
    text.current[field] = value.trim();
    if (field === "markdown" && live) return; // the live document saves itself
    const at = id === NEW ? created?.id : id;
    if (at) save(at, { [field]: value });
    else typed.current[field] = value;
  };

  const setIcon = (icon: string | null) => void api("PATCH /api/pages/:id", { id, body: { icon } }).then((p) => setPage((prev) => (prev?.id === p.id ? { ...prev, icon: p.icon } : prev)));
  const icon = page?.icon;
  const database = page?.kind === "database" || summary?.kind === "database";
  const parent = summary?.parentId ? pages?.find((p) => p.id === summary.parentId) : undefined;

  return (
    <div className="@container h-full min-w-0 overflow-y-auto overscroll-contain">
      {live && <PresenceBar live={live} className="sticky top-0 z-10 float-right me-4 mt-3 h-9 rounded-full bg-background/80 px-1.5 backdrop-blur-sm" />}
      {page && (
        <div
          ref={column}
          // A database is the page: it takes the whole width, as wide tables and boards need.
          className={cn("mx-auto min-h-full px-6 pt-14 pb-32 sm:px-12 sm:pt-16", database ? "max-w-none" : "max-w-180")}
          // The empty page below and beside the last block puts the caret at the end, as in Notion.
          onMouseDown={(e) => {
            const last = column.current?.querySelector(".ProseMirror")?.lastElementChild;
            if (database || e.button || e.target !== e.currentTarget || !last || e.clientY < last.getBoundingClientRect().top) return;
            e.preventDefault();
            focusEnd(column.current);
          }}
        >
          <div className="group/head relative">
            <Popover.Root>
              <Popover.Trigger
                className={cn(
                  "rounded-md outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                  icon
                    ? "mb-2 -ms-1 p-1 text-6xl leading-none"
                    : "absolute bottom-full mb-2 flex h-7 items-center gap-1.5 px-2 -ms-2 text-muted-foreground text-sm opacity-0 group-hover/head:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 pointer-coarse:opacity-100",
                )}
                aria-label={icon ? "Change icon" : undefined}
              >
                {icon ?? (
                  <>
                    <SmilePlusIcon className="size-4" />
                    Add icon
                  </>
                )}
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Positioner sideOffset={4} align="start" className="z-50">
                  <Popover.Popup className="w-72 rounded-xl border bg-popover p-2 text-popover-foreground shadow-lg outline-none">
                    <div className="grid grid-cols-8 gap-0.5">
                      {EMOJI.map((e) => (
                        <Popover.Close key={e} className="grid size-8 place-items-center rounded-md text-lg hover:bg-accent focus-visible:bg-accent outline-none" onClick={() => setIcon(e)}>
                          {e}
                        </Popover.Close>
                      ))}
                    </div>
                    {icon && (
                      <Popover.Close className="mt-1 h-8 w-full rounded-md px-2 text-start text-muted-foreground text-sm outline-none hover:bg-accent hover:text-foreground focus-visible:bg-accent" onClick={() => setIcon(null)}>
                        Remove
                      </Popover.Close>
                    )}
                  </Popover.Popup>
                </Popover.Positioner>
              </Popover.Portal>
            </Popover.Root>
            <textarea
              ref={titleRef}
              rows={1}
              maxLength={500}
              autoFocus={!page.title && !page.markdown}
              value={title}
              placeholder="Untitled"
              aria-label="Title"
              className="block w-full field-sizing-content resize-none overflow-hidden bg-transparent font-bold text-[40px] text-foreground leading-[1.15] tracking-tight outline-none placeholder:text-muted-foreground/50"
              onChange={(e) => {
                const value = e.target.value.replace(/\n/g, " ");
                setTitle(value);
                change("title", value);
              }}
              onKeyDown={(e) => {
                const end = e.currentTarget.selectionStart === title.length;
                if (e.key !== "Enter" && !(e.key === "ArrowDown" && end)) return;
                e.preventDefault();
                if (!database) column.current?.querySelector<HTMLElement>("[contenteditable]")?.focus();
              }}
            />
          </div>
          {/* A value set here is content too: the page is no longer the blank one this view made. */}
          {parent?.kind === "database" && <RowProperties pageId={id} databaseId={parent.id} onEdit={() => made.current === id && (made.current = undefined)} />}
          {database ? (
            <div className="mt-6">
              <Database id={id} />
            </div>
          ) : (
          <div className="mt-4">
            <Editor
              key={live?.doc.guid ?? "draft"}
              live={live}
              value={page.markdown}
              docKey={`${page.id}:${page.updatedAt}`}
              onChange={(md) => change("markdown", md)}
              pageId={id}
              placeholder="Write, or press / for commands"
            />
          </div>
          )}
          <Backlinks id={id} of="page" />
        </div>
      )}
    </div>
  );
}
