mod add;
mod backend;
mod cards;
mod detail;
mod dialog;
mod events;
mod icons;
mod library;
mod notes;
mod pdf;
mod search_menu;
mod settings;
use rune::{AppSpec, Cx, El, Latest, ScrollSpec, TextEdit, col, el, row, text, text_input, tok};
use serde_json::Value;
use std::collections::HashSet;
use url::Url;

const PAGE: usize = 30;
fn field<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or("")
}
fn get(url: Url) -> Result<Value, String> {
    ureq::get(url.as_str())
        .call()
        .map_err(|e| e.to_string())?
        .body_mut()
        .with_config()
        .limit(32 << 20)
        .read_json()
        .map_err(|e| e.to_string())
}
#[derive(Clone, Copy, PartialEq, serde::Deserialize, serde::Serialize)]
enum Mode {
    Feed,
    Table,
    Grid,
}
#[derive(Default)]
struct PendingNote {
    text: String,
    writes: usize,
}
struct State {
    library: library::Options,
    events: events::Events,
    event_due: Option<std::time::Instant>,
    pdf: pdf::PdfViewer,
    settings: settings::Settings,
    add: Option<add::Draft>,
    media: Option<cards::Media>,
    play_target: Option<(String, cards::Action)>,
    wake: Option<rune::Waker>,
    note_nav: notes::navigation::Navigation,
    notes: notes::NoteEditor,
    note_id: Option<String>,
    note_request: Latest<Result<Value, String>>,
    playing: bool,
    play_request: Latest<Result<Value, String>>,
    post_note: TextEdit,
    post_note_dirty: bool,
    pending_notes: std::collections::HashMap<String, PendingNote>,
    link_copied_until: Option<std::time::Instant>,
    post_tags: TextEdit,
    post_update: Option<detail::Writes>,
    search_open: bool,
    search_focused: bool,
    search_index: Option<usize>,
    committed_query: String,
    suggestions: search_menu::Suggestions,
    search_at: Option<std::time::Instant>,
    images: Option<cards::Images>,
    sidebar_open: bool,
    folded: HashSet<String>,
    expanded: HashSet<String>,
    sort: &'static str,
    desc: bool,
    base: Url,
    scope: String,
    query: TextEdit,
    mode: Mode,
    items: Vec<Value>,
    facets: Value,
    pages: Value,
    plugins: Value,
    platform_icons: std::collections::HashMap<String, (String, String)>,
    listing: Latest<(usize, usize, Result<Vec<Value>, String>)>,
    refreshing_list: bool,
    refresh_pending: bool,
    pending_grid: Option<Vec<Value>>,
    grid_scrolled: std::rc::Rc<std::cell::Cell<bool>>,
    facets_request: Latest<Result<Value, String>>,
    pages_request: Latest<Result<Value, String>>,
    plugins_request: Latest<Result<Value, String>>,
    selected: Latest<Result<Value, detail::Error>>,
    post_route: Option<(String, detail::Status)>,
    detail_refs: Latest<Result<Value, String>>,
    referenced_in: Value,
    detail: Option<Value>,
    busy: bool,
    failed_offset: Option<usize>,
    more: bool,
    error: String,
}
impl Drop for State {
    fn drop(&mut self) {
        self.save_post_note();
        if let Some(writes) = self.post_update.take() {
            writes.finish();
        }
    }
}
impl State {
    fn refresh_detail_refs(&self) {
        if let Some(detail) = &self.detail {
            let mut url = self.base.join("api/pages").unwrap();
            url.query_pairs_mut().append_pair("bookmark", field(detail, "id"));
            self.detail_refs.request(url, get);
        }
    }
    fn reload_navigation(&self, changed: u8) {
        if changed & events::PAGES != 0 {
            self.refresh_detail_refs();
        }
        for (flag, path, request) in [
            (
                events::BOOKMARKS | events::PLUGINS,
                "api/facets",
                &self.facets_request,
            ),
            (events::PAGES, "api/pages", &self.pages_request),
            (events::PLUGINS, "api/plugins", &self.plugins_request),
        ] {
            if changed & flag != 0 {
                request.request(self.base.join(path).unwrap(), get);
            }
        }
    }
    fn listing_url(&self) -> Url {
        let mut url = self.base.join("api/bookmarks").unwrap();
        url.query_pairs_mut()
            .append_pair("format", "native")
            .append_pair("q", &self.committed_query);
        if !self.sort.is_empty() {
            url.query_pairs_mut()
                .append_pair("sort", self.sort)
                .append_pair("dir", if self.desc { "desc" } else { "asc" });
        }
        if !self.scope.is_empty() {
            url.query_pairs_mut().append_pair("scope", &self.scope);
        }
        self.library.apply_filters(&mut url);
        url
    }
    fn load(&mut self, offset: usize) {
        if offset == 0 {
            self.refresh_pending = false;
            self.pending_grid = None;
        }
        self.load_range(offset, Vec::new(), PAGE);
    }
    fn load_range(&mut self, offset: usize, mut items: Vec<Value>, requested: usize) {
        let base = self.listing_url();
        self.refreshing_list = false;
        self.busy = true;
        self.failed_offset = None;
        self.listing.request((), move |()| {
            let result = (|| {
                while items.len() < requested {
                    let limit = (requested - items.len()).min(200);
                    let mut url = base.clone();
                    url.query_pairs_mut()
                        .append_pair("offset", &(offset + items.len()).to_string())
                        .append_pair("limit", &limit.to_string());
                    let page: Vec<Value> = serde_json::from_value(get(url)?).map_err(|e| e.to_string())?;
                    let done = page.len() < limit;
                    items.extend(page);
                    if done { break; }
                }
                Ok(items)
            })();
            (offset, requested, result)
        });
    }
    fn search(&mut self) {
        self.committed_query = self.query.text.trim().to_owned();
        if self.note_nav.active() || self.note_id.is_some() || self.post_route.is_some() {
            self.choose(self.scope.clone());
        } else {
            self.load(0)
        }
    }
    fn choose(&mut self, scope: String) {
        self.sidebar_open = false;
        self.close_detail();
        self.note_request.cancel();
        self.note_nav.close_panel();
        self.note_id = None;
        self.scope = scope;
        self.load(0);
    }
    fn open_note(&mut self, id: &str) {
        self.sidebar_open = false;
        self.close_detail();
        self.note_nav.close_panel();
        self.note_id = Some(id.into());
        let mut url = self.base.join("api/pages/").unwrap();
        url.path_segments_mut().unwrap().pop_if_empty().push(id);
        self.note_request.request(url, get);
    }
    fn close_detail(&mut self) {
        self.save_post_note();
        self.link_copied_until = None;
        self.post_route = None;
        self.selected.cancel();
        self.detail_refs.cancel();
        self.play_request.cancel();
        self.playing = false;
        self.media = None;
        self.play_target = None;
        self.detail = None;
    }
    fn save_post_note(&mut self) {
        if std::mem::take(&mut self.post_note_dirty) {
            self.patch_post(serde_json::json!({"note":self.post_note.text}));
        }
    }
    fn patch_post(&mut self, patch: Value) {
        let Some(v) = &self.detail else { return };
        let mut url = self.base.join("api/bookmarks/").unwrap();
        url.path_segments_mut()
            .unwrap()
            .pop_if_empty()
            .push(field(v, "id"));
        if let Some(writes) = &self.post_update {
            if let Some(note) = patch["note"].as_str() {
                let pending = self.pending_notes.entry(field(v, "id").to_owned()).or_default();
                pending.text = note.to_owned();
                pending.writes += 1;
            }
            writes.send(field(v, "id"), url, patch);
        }
    }
    fn save(&mut self) {
        let Some(draft) = &mut self.add else { return };
        if draft.saving || (!draft.valid_link() && draft.files.is_empty()) {
            return;
        }
        draft.saving = true;
        if !draft.files.is_empty() {
            let sent = draft.begin_upload();
            draft.saved.request(
                (
                    self.base.join("api/files").unwrap(),
                    draft.files.iter().map(|f| f.source.clone()).collect(),
                    sent,
                    self.wake.as_ref().unwrap().clone(),
                ),
                |(url, files, sent, wake)| add::upload(url, files, sent, wake),
            );
        } else {
            draft.saved.request(
                (self.base.join("api/bookmarks").unwrap(), draft.bookmark()),
                add::post_json,
            );
        }
    }
    fn act(&mut self, id: &str, a: cards::Action) {
        if matches!(a.kind.as_str(), "play" | "image") {
            self.play_request.cancel();
            self.playing = false;
        }
        if a.kind == "play" {
            self.media = None;
            self.play_target = Some((id.to_string(), a.clone()));
        }
        match a.kind.as_str() {
            "disclosure" => {
                if let Some(key) = a.url {
                    if !self.expanded.remove(&key) {
                        self.expanded.insert(key);
                    }
                }
            }
            "play" | "image" => {
                let bookmark = self
                    .detail
                    .iter()
                    .chain(&self.items)
                    .find(|v| field(v, "id") == id);
                let attachment = a
                    .index
                    .and_then(|i| bookmark.and_then(|b| b["attachments"].get(i)));
                if a.kind == "play"
                    && a.index.is_some()
                    && attachment.is_some_and(|v| v["path"].is_null())
                {
                    let mut url = self.base.join("api/bookmarks/").unwrap();
                    url.path_segments_mut()
                        .unwrap()
                        .pop_if_empty()
                        .push(id)
                        .push("media");
                    self.playing = true;
                    self.play_request
                        .request((url, a.index.unwrap()), |(url, index)| {
                            ureq::post(url.as_str())
                                .send_json(serde_json::json!({"index":index}))
                                .map_err(|e| e.to_string())?
                                .body_mut()
                                .read_json()
                                .map_err(|e| e.to_string())
                        });
                    return;
                }
                let source = attachment
                    .and_then(|v| v["path"].as_str().map(|p| format!("/media/{p}")))
                    .or(a.url)
                    .or_else(|| attachment.and_then(|v| v["url"].as_str()).map(String::from));
                if let (Some(src), Some(w)) = (source, &self.wake) {
                    if let Ok(url) = self.base.join(&src) {
                        let kind = if a.kind == "image" {
                            "image"
                        } else if attachment.is_some_and(|v| field(v, "type") == "audio") {
                            "audio"
                        } else {
                            "video"
                        };
                        let mut media = cards::Media::new(kind, url.to_string(), w.clone());
                        if let cards::Media::Image(gallery) = &mut media {
                            gallery.trigger = a.trigger;
                        }
                        if let Some(v) = bookmark {
                            media.set_gallery(&self.base, v);
                            media.annotate(v);
                        }
                        self.media = Some(media);
                    }
                }
            }
            "link" => {
                if let Some(url) = a
                    .url
                    .and_then(|s| self.base.join(&s).ok())
                    .filter(|u| matches!(u.scheme(), "http" | "https"))
                {
                    if let Err(err) = std::process::Command::new("open").arg(url.as_str()).spawn() {
                        self.error = err.to_string();
                    }
                }
            }
            "replies" | "refresh" => {
                if matches!(&self.post_route, Some((active, detail::Status::Refreshing)) if active == id) {
                    return;
                }
                self.post_route = Some((id.to_owned(), detail::Status::Refreshing));
                let mut url = self.base.join("api/bookmarks/").unwrap();
                url.path_segments_mut().unwrap().pop_if_empty().push(id);
                self.selected.request((url, a.kind == "replies"), detail::refresh);
            }
            _ => self.open(id),
        }
    }
    fn open(&mut self, id: &str) {
        self.save_post_note();
        self.link_copied_until = None;
        self.post_route = Some((id.to_owned(), detail::Status::Loading));
        self.play_request.cancel();
        self.playing = false;
        self.media = None;
        self.play_target = None;
        self.note_nav.close_panel();
        self.note_id = None;
        let mut url = self.base.join("api/bookmarks/").unwrap();
        url.path_segments_mut().unwrap().pop_if_empty().push(id);
        url.set_query(Some("format=native&view=detail"));
        self.selected.request(url, detail::fetch);
    }
}
fn button(label: &str, active: bool, action: impl Fn(&mut State) + 'static) -> El {
    let t = tok::theme(true);
    let item = row()
        .role("button")
        .label(label.to_owned())
        .focusable(true)
        .h(34.)
        .px(10.)
        .items_center()
        .radius(7.)
        .child(text(label.to_string()).font(tok::type_::BODY).color(t.text));
    (if active { item.fill(t.card) } else { item }).on_press(action)
}
fn sync_activity(s: &State) -> Option<El> {
    let accounts = s.events.accounts();
    let mut rows = Vec::new();
    for a in accounts.iter().filter(|a| field(a, "status") == "syncing") {
        let progress = &a["progress"];
        let full = &progress["full"];
        let name = if full.is_object() {
            "Full posts"
        } else {
            progress["feed"]
                .as_str()
                .or(a["label"].as_str())
                .or(a["identity"]["name"].as_str())
                .unwrap_or(field(a, "id"))
        };
        let count = if let Some(done) = full["done"].as_u64() {
            format!("{done} of {}", done + full["left"].as_u64().unwrap_or(0))
        } else {
            let seen = progress["seen"]
                .as_u64()
                .map(|n| n.to_string())
                .unwrap_or_default();
            match progress["fresh"].as_u64() {
                Some(n) if n > 0 => format!("+{n}  {seen}"),
                _ => seen,
            }
        };
        let plugin = field(a, "plugin").to_owned();
        let id = field(a, "id").to_owned();
        rows.push(
            row()
                .h(32.)
                .px(8.)
                .gap(8.)
                .items_center()
                .hover_group()
                .child(icons::scope(s, &plugin))
                .child(
                    text(name.to_owned())
                        .grow(1.)
                        .truncate()
                        .on_press(move |s: &mut State| {
                            s.sidebar_open = false;
                            s.settings.platform(&s.base, &plugin);
                        }),
                )
                .child(
                    text(count)
                        .group_opacity(1., 0.)
                        .font(tok::type_::LABEL)
                        .color(tok::theme(true).text_secondary),
                )
                .child(
                    icons::icon(s, "X")
                        .pin(None, Some(8.), Some(8.), None)
                        .group_opacity(0., 1.)
                        .role("button")
                        .label("Stop sync")
                        .focusable(true)
                        .help("Stop sync")
                        .on_press(move |s: &mut State| s.settings.stop_sync(&s.base, &id)),
                ),
        );
    }
    if rows.is_empty() {
        return None;
    }
    Some(
        col()
            .max_h(120.)
            .px(8.)
            .pt(8.)
            .border_sides([1., 0., 0., 0.], tok::theme(true).card_border)
            .scroll(ScrollSpec {
                stick_bottom: false,
            })
            .children(rows),
    )
}

fn scope_button(s: &State, name: &str, scope: String, count: u64) -> El {
    let t = tok::theme(true);
    let platform = s.facets["plugins"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|p| field(p, "id") == scope);
    let can_fold = platform
        .and_then(|p| {
            p["collections"]
                .as_array()
                .map(|c| !c.is_empty() && !(c.len() == 1 && c[0]["count"] == p["count"]))
        })
        .unwrap_or(false);
    let syncing = platform.is_some() && s.events.accounts().iter().any(|a| a["plugin"] == scope && a["status"] == "syncing");
    let status_icon = if syncing {
        rune_kit::Spinner::new().size(16.).build(&rune_kit::Kit::neutral(true)).label("Syncing")
    } else {
        icons::scope(s, &scope)
    };
    let glyph = if can_fold {
        let id = scope.clone();
        el().size(16., 16.)
            .child(status_icon.group_opacity(1., 0.))
            .child(
                icons::icon(
                    s,
                    if s.folded.contains(&id) {
                        "ChevronRight"
                    } else {
                        "ChevronDown"
                    },
                )
                .pin(Some(0.), Some(0.), None, None)
                .group_opacity(0., 1.),
            )
            .key(format!("toggle-{id}"))
            .role("button")
            .expanded(!s.folded.contains(&id))
            .label(format!("Toggle {name} collections"))
            .on_press(move |s: &mut State| {
                if !s.folded.remove(&id) {
                    s.folded.insert(id.clone());
                }
                let _ =
                    rune::prefs::Prefs::open("Bookmarkio.Rune").set("foldedPlatforms", &s.folded);
            })
    } else {
        status_icon
    };
    let item = row()
        .key(format!("scope-{scope}"))
        .role("button")
        .hover_group()
        .h(32.)
        .w_full()
        .items_center()
        .px(8.)
        .gap(8.)
        .radius(7.)
        .child(glyph)
        .child(
            text(name.to_string())
                .grow(1.)
                .font(tok::type_::BODY)
                .color(t.text),
        )
        .child(
            text(
                count
                    .to_string()
                    .as_bytes()
                    .rchunks(3)
                    .rev()
                    .map(|v| std::str::from_utf8(v).unwrap())
                    .collect::<Vec<_>>()
                    .join(","),
            )
            .font(tok::type_::LABEL)
            .color(t.text_secondary),
        );
    (if s.scope == scope && s.library.filter_count() == 0 && s.note_id.is_none() && !s.note_nav.active() {
        item.fill(rune::color::hex("#1d1d1d").unwrap())
    } else {
        item
    })
    .hover_fill(t.card)
    .on_press(move |s: &mut State| {
        s.query = TextEdit::new("");
        s.committed_query.clear();
        s.library.clear_filters();
        s.choose(scope.clone())
    })
}
fn item(s: &State, v: &Value, width: f32) -> El {
    let t = tok::theme(true);
    let id = field(v, "id").to_owned();
    {
        let in_detail = s.detail.as_ref().is_some_and(|d| std::ptr::eq(v, d));
        let surface = if in_detail { "detail" } else { "list" };
        let card_key = format!("{surface}-{id}");
        if let (Ok(node), Some(images)) = (
            cards::CardNode::visible(&v["ui"], &card_key, &s.expanded),
            &s.images,
        ) {
            let ctx = cards::CardContext {
                base_url: s.base.as_str().trim_end_matches('/'),
                images,
                width,
                expanded: &s.expanded,
                key: &card_key,
            };
            let target = id.clone();
            let active = s
                .play_target
                .as_ref()
                .filter(|(owner, _)| {
                    owner == &id
                        && (s.detail.is_none()
                            || s.detail.as_ref().is_some_and(|d| std::ptr::eq(v, d)))
                })
                .and_then(|(_, action)| {
                    Some((action, s.media.as_ref().filter(|m| !m.fullscreen())?))
                });
            let card = cards::render_media(&node, &ctx, active, move |s: &mut State, a| {
                s.act(&target, a)
            });
            if in_detail
                || s.add.as_ref().is_some_and(|draft| draft.is_preview(v))
            {
                return col().w(width).child(card);
            }
            return col()
                .w(width)
                .padding(14.)
                .border(1., rune::color::hex("#282828").unwrap())
                .child(card)
                .on_press(move |s: &mut State| s.open(&id));
        }
    }
    let title = [field(v, "title"), field(v, "text"), field(v, "url")]
        .into_iter()
        .find(|s| !s.is_empty())
        .unwrap_or("");
    let mut content = if s.mode == Mode::Table {
        row().h(40.)
    } else {
        col().gap(8.).padding(12.)
    };
    content = content
        .child(
            text(title.to_string())
                .font(tok::type_::BODY)
                .color(t.text)
                .grow(1.),
        )
        .child(
            text(field(v, "author").to_string())
                .font(tok::type_::LABEL)
                .color(t.text_secondary),
        );
    content.w(width).on_press(move |s: &mut State| s.open(&id))
}
fn timeline(s: &State, mut list: El, width: f32) -> El {
    if s.items.is_empty() && !s.busy && s.failed_offset.is_none() && s.error.is_empty() {
        return list.child(library::empty(s, width));
    }
    if s.mode == Mode::Grid {
        list = list.child(library::grid(s, width));
    } else {
        let table = s.mode == Mode::Table;
        if table {
            list = list.child(library::table_header(s, width));
        }
        if s.busy && s.items.is_empty() {
            list = list.child(text("Loading…").color(tok::theme(true).text_secondary));
        }
        list = list.child(
            col()
                .key(if table { "table-rows" } else { "feed-rows" })
                .w(width)
                .growth(rune::GrowthSpec::default())
                .virtual_rows(
                    s.items.len(),
                    if table { 37. } else { 240. },
                    |s: &State, i| field(&s.items[i], "id").into(),
                    move |s: &State, i| {
                        if table {
                            library::table_row(s, &s.items[i], width)
                        } else {
                            item(s, &s.items[i], width)
                        }
                    },
                )
                .virtual_overscan(0.6, 0.25),
        );
    }
    list
}
fn view(s: &State, cx: &mut Cx<State>) -> El {
    cx.web_focus();
    if let Some(images) = &s.images {
        images.scale.set(cx.env().scale);
    }
    if let Some(media) = &s.media {
        media.observe_window(cx.is_full_screen());
    }
    let t = tok::theme(true);
    let scroll = ScrollSpec {
        stick_bottom: false,
    };
    let window_width = cx.window_size().0;
    let compact = window_width <= 768.;
    let inset_border = window_width >= 768.;
    let chrome = cx.chrome_insets();
    let leading_chrome = if compact { chrome.leading } else { 0. };
    let header = col()
        .w_full()
        .px(8.)
        .pb(8.)
        .gap(8.)
        .pt(if cx.is_full_screen() { 8. } else { 40. })
        .window_drag()
        .child({
            let asset = include_str!("../../../brand/final/lockup-horizontal-on-dark.svg");
            let mut brand = el().size(126., 20.).label("Bookmarkio");
            if let Some(images) = &s.images {
                let image = images.svg(asset, 126.);
                brand = brand.pixels_fit(image.pixels(), rune::SurfaceFit::Fit);
            }
            row().h(32.).px(8.).items_center().child(brand)
        })
        .child(
            row()
                .key("open-add")
                .role("button")
                .label("Add")
                .h(32.)
                .px(10.)
                .gap(8.)
                .items_center()
                .radius(8.)
                .fill(rune::color::hex("#f2f2f2").unwrap())
                .child(text("+").font(tok::type_::TITLE).color(t.bg))
                .child(text("Add").grow(1.).font(tok::type_::BODY).color(t.bg))
                .child(
                    text("A")
                        .font(tok::type_::LABEL)
                        .color(rune::color::hex("#676767").unwrap()),
                )
                .on_press_tx(|_: &mut State, tx| {
                    let menu = rune::PopupMenu::new()
                        .item(
                            rune::PopupItem::new("link", "Link")
                                .symbol("link")
                                .key_equivalent("a".parse().unwrap()),
                        )
                        .item(
                            rune::PopupItem::new("page", "Page")
                                .symbol("doc.text")
                                .key_equivalent("p".parse().unwrap()),
                        )
                        .item(rune::PopupItem::new("folder", "Folder").symbol("folder"));
                    tx.popup_menu(menu, "open-add", |s: &mut State, result, tx| match result {
                        Some("link") => {
                            s.sidebar_open = false;
                            add::open(s, &[]);
                            tx.focus("add-url", true);
                        }
                        Some(kind) => notes::navigation::create_root(s, kind),
                        None => {}
                    });
                }),
        );
    let mut sidebar = col()
        .key("sidebar-scroll")
        .w_full()
        .px(8.)
        .pt(8.)
        .scroll(scroll)
        .instant_changes()
        .child(scope_button(
            s,
            "All posts",
            String::new(),
            s.facets["plugins"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|p| p["count"].as_u64())
                .sum(),
        ))
        .child(
            col()
                .py(16.)
                .child(notes::navigation::sidebar(s).key("notes-tree")),
        );
    for p in s.facets["plugins"].as_array().into_iter().flatten() {
        let id = field(p, "id");
        sidebar = sidebar.child(scope_button(
            s,
            field(p, "name"),
            id.into(),
            p["count"].as_u64().unwrap_or(0),
        ));
        let collections = p["collections"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        if s.folded.contains(id)
            || (collections.len() == 1 && collections[0]["count"] == p["count"])
        {
            continue;
        }
        for c in collections {
            sidebar = sidebar.child(
                el().key(format!("collection-{id}-{}", field(c, "name")))
                    .pl(18.)
                    .child(scope_button(
                        s,
                        field(c, "name"),
                        format!("{id}/{}", field(c, "name")),
                        c["count"].as_u64().unwrap_or(0),
                    )),
            );
        }
    }
    sidebar = sidebar.children(library::sidebar_tags(s));
    let activity = sync_activity(s);
    let sidebar = col()
        .w(if compact { 288. } else { 240. })
        .h_full()
        .child(header)
        .child(sidebar.grow(1.).shrink())
        .children(activity)
        .child(
            row()
                .key("open-settings")
                .focusable(true)
                .h(48.)
                .items_center()
                .gap(8.)
                .px(16.)
                .child(icons::icon(s, "Settings"))
                .child(text("Settings").color(t.text))
                .on_press(|s: &mut State| {
                    s.sidebar_open = false;
                    s.settings.open(&s.base)
                }),
        );
    let mut breadcrumb = notes::navigation::breadcrumb_bar(s);
    let sidebar_width = if compact { 0. } else { 240. };
    let border = if inset_border { 1. } else { 0. };
    let bar_width = (window_width - sidebar_width - 8. - 2. * border).max(180.);
    let toolbar_width = (bar_width - leading_chrome - chrome.trailing).max(0.);
    if compact {
        breadcrumb = row()
            .items_center()
            .gap(4.)
            .child(
                el().key("open-sidebar")
                    .label("Open sidebar")
                    .role("button")
                    .focusable(true)
                    .size(28., 28.)
                    .center()
                    .child(icons::icon(s, "PanelLeft"))
                    .on_press(|s: &mut State| s.sidebar_open = true),
            )
            .child(breadcrumb.min_w(0.).shrink());
    }
    let browsing_folder = s.note_nav.folder_id().is_some();
    let has_crumbs = browsing_folder || s.note_id.is_some();
    let leading_min = if has_crumbs {
        100.
    } else if compact {
        28.
    } else {
        0.
    };
    let icon_only_create = cx.window_size().0 < 480.;
    let small_controls = window_width < 640.;
    let library_actions = if small_controls { 142. } else { 132. };
    let actions_min = if s.note_id.is_some() || s.note_nav.browsing_graph() {
        0.
    } else if browsing_folder {
        (if icon_only_create { 150. } else { 300. }) + if s.mode == Mode::Grid { 100. } else { 0. }
    } else if s.mode == Mode::Grid {
        library_actions + 92.
    } else {
        library_actions
    };
    let columns = (toolbar_width - 48.).max(0.);
    let field_width = (columns - leading_min - actions_min).clamp(48., 512.);
    let action_width = ((columns - field_width) / 2.).max(actions_min);
    let leading_width = (columns - field_width - action_width).max(0.);
    let search = row()
        .key("search-box")
        .w(field_width)
        .h(32.)
        .px(8.)
        .gap(8.)
        .items_center()
        .radius(8.)
        .fill(rune::color::hex("#1f1f1f").unwrap())
        .focus_within_ring(1., 0., t.card_border)
        .child(icons::icon(s, "Search"))
        .child(
            text_input(&s.query, tok::type_::BODY)
                .key("search")
                .label("Search")
                .grow(1.)
                .shrink()
                .h(20.)
                .color(t.text)
                .placeholder("Search", t.text_secondary)
                .on_focus_change(|s: &mut State, focused, _| {
                    s.search_focused = focused;
                    s.search_open = focused;
                    s.search_index = None;
                })
                .on_press(|s: &mut State| s.search_open = true)
                .on_key_preview(search_menu::keyboard)
                .on_edit(|s: &mut State| &mut s.query)
                .on_input_change(|s: &mut State, tx| {
                    s.search_open = true;
                    s.search_index = None;
                    let delay = std::time::Duration::from_millis(120);
                    s.search_at = Some(std::time::Instant::now() + delay);
                    tx.wake_after(delay);
                })
                .on_submit(|s: &mut State, tx| {
                    tx.blur();
                    s.search_open = false;
                    s.search_at = None;
                    s.search()
                }),
        )
        .children((!s.search_focused).then(|| search_menu::key_cap("/")));
    let mut actions = row()
        .w(action_width)
        .gap(12.)
        .items_center()
        .justify_end();
    if s.note_id.is_none() && !s.note_nav.browsing_graph() {
        if browsing_folder {
            actions = actions.child(notes::navigation::create_actions(s, icon_only_create));
        } else {
            actions = actions.child(library::filter_button(s, window_width));
        }
        if s.mode == Mode::Grid {
            actions = actions.child(library::view_options(s));
        }
        let mut modes = row()
            .role("group")
            .label("View")
            .gap(2.)
            .padding(2.)
            .radius(8.)
            .fill(rune::color::hex("#1f1f1f").unwrap());
        for (name, mode, key) in [
            ("Feed", Mode::Feed, "LayoutList"),
            ("Table", Mode::Table, "Table2"),
            ("Grid", Mode::Grid, "LayoutGrid"),
        ] {
            let control = el()
                .key(format!("view-{name}"))
                .role("button")
                .focusable(true)
                .checked(s.mode == mode)
                .help(name)
                .size(if small_controls { 30. } else { 28. }, if small_controls { 30. } else { 26. })
                .radius(5.)
                .center()
                .label(name)
                .child(icons::icon(s, key));
            modes = modes.child(
                (if s.mode == mode {
                    control.fill(rune::color::hex("#313131").unwrap())
                } else {
                    control
                })
                .on_press(move |s: &mut State| {
                    s.mode = mode;
                    let _ = rune::prefs::Prefs::open("Bookmarkio.Rune").set("view", &mode);
                }),
            );
        }
        actions = actions.child(modes);
    }
    let toolbar = col()
        .w_full()
        .child(
            row()
                .window_drag()
                .h(48.)
                .pl(12. + leading_chrome)
                .pr(12. + chrome.trailing)
                .gap(12.)
                .items_center()
                .child(breadcrumb.w(leading_width).shrink().clip_rounded(0.))
                .child(search)
                .child(actions),
        )
        .child(
            el().w_full()
                .h(1.)
                .fill(rune::color::hex("#282828").unwrap()),
        );
    let available = bar_width;
    let wide = cx.window_size().0 >= 1100.;
    let column = (available - 480.).clamp(420., 680.);
    let pane_width = if wide {
        available - column
    } else if compact {
        window_width
    } else {
        560.
    };
    let split = s.post_route.is_some() && s.note_id.is_none() && wide;
    let feed_width = if split && s.mode != Mode::Table {
        column
    } else {
        available
    };
    let width = if s.mode == Mode::Feed {
        if wide { column } else { available.min(680.) }
    } else {
        feed_width
    };
    let page_ahead = if s.mode == Mode::Grid {
        cx.window_size().1.max(320.)
    } else {
        320.
    };
    let mut list = col()
        .key(
            s.note_id
                .as_deref()
                .or_else(|| s.note_nav.folder_id())
                .unwrap_or(if s.note_nav.browsing_graph() {
                    "note-graph"
                } else {
                    "bookmarks"
                })
                .to_owned(),
        )
        .grow(1.)
        .shrink()
        .w_full()
        .items_center()
        .scroll(scroll)
        .on_scroll_tail_gap_if(page_ahead, |s: &mut State, far| {
            if !far && !s.note_nav.active() && s.more && !s.busy && s.failed_offset.is_none() && s.note_id.is_none() {
                s.load(s.pending_grid.as_ref().unwrap_or(&s.items).len());
                return true;
            }
            false
        });
    if s.mode == Mode::Grid && !s.note_nav.active() && s.note_id.is_none() {
        let scrolled = s.grid_scrolled.clone();
        let wake = s.wake.clone();
        list = list.on_scroll_offset(move |pos| {
            let off_top = pos.offset[1] >= 1.;
            if scrolled.replace(off_top) && !off_top && let Some(wake) = &wake {
                wake();
            }
        });
    }
    if let Some(panel) = notes::navigation::panel(s, available, cx.window_size().1 - 74.) {
        list = list.child(panel);
    } else if s.note_id.is_some() && s.note_request.is_pending() {
        list = list.child(text("Loading…").color(t.text_secondary));
    } else if s.note_id.is_some() {
        list = list.child(notes::view_with(
            &s.notes,
            cx.window_size().0 < 640.,
            |key| icons::icon(s, key),
            |s: &mut State| &mut s.notes,
            |v, compact| notes::embed(s, v, compact, (available - 96.).clamp(100., 624.)),
            |s, is_page, id| {
                if is_page {
                    s.open_note(id)
                } else {
                    s.note_id = None;
                    s.open(id)
                }
            },
        ));
    } else {
        list = timeline(s, list, width);
        if let Some(offset) = s.failed_offset {
            let message = if offset == 0 { "Couldn’t load posts." } else { "Couldn’t load more posts." };
            let retry = button("Retry", false, move |s| s.load(offset))
                .key("retry-bookmarks").role("button").label("Retry").focusable(true);
            let notice = row().w_full().items_center().justify_center().gap(12.).py(8.).role("alert")
                .child(text(message).font(tok::type_::BODY).color(t.text_secondary)).child(retry);
            list = col().grow(1.).shrink().min_h(0.).w_full().child(notice).child(list);
        }
        if s.mode == Mode::Table {
            let mut table = el().grow(1.).shrink().min_h(0.).w_full().child(list.pin(
                Some(0.),
                Some(0.),
                Some(0.),
                Some(0.),
            ));
            if s.post_route.is_some() && wide {
                table = table.child(detail::view(s, pane_width, small_controls).pin(
                    None,
                    Some(0.),
                    Some(0.),
                    Some(0.),
                ));
            }
            list = table;
        } else if s.post_route.is_some() && wide {
            let pane = detail::view(s, pane_width, small_controls);
            list = row()
                .grow(1.)
                .shrink()
                .min_h(0.)
                .w_full()
                .child(list.w(feed_width))
                .child(pane);
        }
    }
    if !s.error.is_empty() {
        list = list.child(text(s.error.clone()).color(t.text));
    }
    let mut filter_layer = Vec::new();
    let mut shell = row()
        .key("app-shell")
        .w_full()
        .h_full()
        .py(8.)
        .pr(8.)
        .fill(rune::color::hex("#0c0c0c").unwrap());
    let mut drawer = None;
    if !compact {
        if s.sidebar_open {
            shell = shell.on_layout(|s: &mut State, _| s.sidebar_open = false);
        }
        shell = shell.child(sidebar);
    } else if s.sidebar_open {
        let mut layer = Vec::new();
        rune_kit::headless::Dialog::new("sidebar")
            .open(true)
            .label("Sidebar")
            .focus_return("open-sidebar")
            .scrim(el().fill(rune::Color::BLACK.alpha(0.46)))
            .layer_box(row())
            .content(sidebar.fill(t.bg))
            .on_close(|s: &mut State| s.sidebar_open = false)
            .build(&mut layer);
        drawer = Some(
            el().pin(Some(0.), Some(0.), Some(0.), Some(0.))
                .children(layer),
        );
    }
    let mut root = shell.child(
        col()
            .grow(1.)
            .shrink()
            .h_full()
            .radius(12.)
            .clip_rounded(12.)
            .padding(border)
            .border(border, rune::color::hex("#282828").unwrap())
            .fill(rune::color::hex("#161616").unwrap())
            .child(toolbar)
            .children(
                (s.note_id.is_none() && !s.note_nav.active())
                    .then(|| library::filters(s, &mut filter_layer))
                    .flatten(),
            )
            .child(list),
    );
    if let Some(drawer) = drawer {
        root = el()
            .w_full()
            .h_full()
            .child(root.inert().a11y_hidden())
            .child(drawer);
    }
    root = root
        .children(filter_layer)
        .children(search_menu::view(s, field_width));
    if !wide && let Some((id, _)) = &s.post_route {
        let mut layer = Vec::new();
        rune_kit::headless::Dialog::new("post-sheet")
            .label("Post")
            .open(true)
            .focus_return(id.as_str())
            .scrim(el().fill(rune::Color::BLACK.alpha(0.4)))
            .layer_box(row().justify_end())
            .content(detail::view(s, pane_width, small_controls))
            .on_close(State::close_detail)
            .build(&mut layer);
        root = el()
            .w_full()
            .h_full()
            .child(root.inert().a11y_hidden())
            .child(
                el().pin(Some(0.), Some(0.), Some(0.), Some(0.))
                    .children(layer),
            );
    }
    if s.playing {
        root = root.child(
            el().pin(Some(0.), Some(0.), Some(0.), Some(0.))
                .center()
                .fill(t.bg.alpha(0.8))
                .child(text("Loading media…").color(t.text)),
        );
    }
    if let (Some(media), Some(images)) = (&s.media, &s.images)
        && media.overlay()
    {
        let overlay = media.view(
            images,
            s.base.as_str(),
            cx.window_size(),
            |s: &mut State, tx| {
                if let Some(m) = &s.media
                    && m.fullscreen()
                {
                    m.leave_fullscreen(tx);
                } else {
                    s.media = None;
                }
            },
        );
        return el()
            .w_full()
            .h_full()
            .child(root.inert().a11y_hidden())
            .child(overlay);
    }
    if s.add.is_some() || s.settings.visible {
        let overlay = match &s.add {
            Some(draft) => add::view(s, draft, cx.window_size())
                .on_drop_files(|s: &mut State, files, _| add::open(s, files)),
            None => settings::view(s, cx.window_size()),
        };
        return el()
            .w_full()
            .h_full()
            .child(root.inert().a11y_hidden())
            .child(overlay);
    }
    el().w_full()
        .h_full()
        .child(root.on_drop_files(|s: &mut State, files, _| add::open(s, files)))
}
fn main() -> Result<(), String> {
    let _backend = backend::Backend::start()?;
    let mut spec = AppSpec::new(
        "Bookmarkio",
        (1280., 800.),
        || State {
            library: Default::default(),
            events: Default::default(),
            event_due: None,
            pdf: Default::default(),
            settings: Default::default(),
            add: None,
            media: None,
            play_target: None,
            wake: None,
            note_nav: Default::default(),
            notes: Default::default(),
            note_id: None,
            note_request: Latest::default(),
            playing: false,
            play_request: Latest::default(),
            post_note: TextEdit::new(""),
            post_note_dirty: false,
            pending_notes: Default::default(),
            link_copied_until: None,
            post_tags: TextEdit::new(""),
            post_update: None,
            search_open: false,
            search_focused: false,
            search_index: None,
            committed_query: String::new(),
            suggestions: Default::default(),
            search_at: None,
            images: None,
            sidebar_open: false,
            folded: rune::prefs::Prefs::open("Bookmarkio.Rune")
                .get("foldedPlatforms")
                .unwrap_or_default(),
            expanded: HashSet::new(),
            sort: "",
            desc: true,
            base: Url::parse(&std::env::var("BOOKMARKIO_URL").unwrap_or_else(|_| {
                format!(
                    "http://127.0.0.1:{}",
                    std::env::var("BOOKMARKEST_PORT").unwrap_or_else(|_| "4747".into())
                )
            }))
            .expect("valid Bookmarkio server URL"),
            scope: String::new(),
            query: TextEdit::new(""),
            mode: rune::prefs::Prefs::open("Bookmarkio.Rune")
                .get("view")
                .unwrap_or(Mode::Feed),
            items: vec![],
            facets: Value::Null,
            pages: Value::Null,
            plugins: Value::Null,
            platform_icons: Default::default(),
            listing: Latest::default(),
            refreshing_list: false,
            refresh_pending: false,
            pending_grid: None,
            grid_scrolled: Default::default(),
            facets_request: Latest::default(),
            pages_request: Latest::default(),
            plugins_request: Latest::default(),
            selected: Latest::default(),
            post_route: None,
            detail_refs: Latest::default(),
            referenced_in: Value::Null,
            detail: None,
            busy: false,
            failed_offset: None,
            more: false,
            error: String::new(),
        },
        view,
    );
    spec.setup = Some(|s, w| {
        s.pdf.set_waker(w.clone());
        s.settings.set_waker(w.clone());
        s.note_nav.set_waker(w.clone());
        s.suggestions.set_waker(w.clone());
        s.play_request.set_waker(w.clone());
        s.post_update = Some(detail::Writes::new(w.clone()));
        s.wake = Some(w.clone());
        s.note_request.set_waker(w.clone());
        s.images = Some(cards::Images::new(w.clone()));
        s.listing.set_waker(w.clone());
        for request in [&s.facets_request, &s.pages_request, &s.plugins_request] {
            request.set_waker(w.clone());
        }
        s.selected.set_waker(w.clone());
        s.detail_refs.set_waker(w.clone());
        let params: std::collections::HashMap<_, _> = s.base.query_pairs().into_owned().collect();
        s.base.set_query(None);
        if let Some(scope) = params.get("scope") {
            s.scope = scope.clone();
        }
        if let Some(view) = params.get("view") {
            s.mode = match view.as_str() {
                "table" => Mode::Table,
                "grid" => Mode::Grid,
                _ => Mode::Feed,
            };
        }
        if let Some(q) = params.get("q") {
            s.query = TextEdit::new(q);
            s.committed_query = q.clone();
        }
        if let Some(id) = params.get("post") {
            s.open(id);
        } else if let Some(id) = params.get("page") {
            if id == "graph" {
                notes::navigation::open_graph(s);
            } else if id == "notes" {
                notes::navigation::open(s, "");
            } else {
                s.open_note(id);
            }
        }
        s.events.connect(&s.base, w.clone());
        s.reload_navigation(events::ALL);
        s.load(0);
    });
    spec.poll = Some(|s, _, tx| {
        let mut dirty = s.notes.poll();
        if s.link_copied_until.is_some_and(|end| std::time::Instant::now() >= end) {
            s.link_copied_until = None;
            dirty = true;
        }
        dirty |= s.suggestions.poll(&mut s.error);
        dirty |= s.library.poll_filters(&s.base);
        dirty |= s.add.as_mut().is_some_and(|draft| draft.poll(&s.base));
        if let Some(id) = s.notes.take_opened_page().filter(|_| s.note_id.is_some()) {
            s.open_note(&id);
            dirty = true;
        }
        if let Some((plugin, author)) = s.notes.open_creator.take().filter(|_| s.note_id.is_some())
        {
            s.library.filter_creator(&author);
            s.choose(plugin);
            dirty = true;
        }
        if s.events.pending() {
            let now = std::time::Instant::now();
            let due = *s
                .event_due
                .get_or_insert_with(|| now + std::time::Duration::from_secs(1));
            if due > now {
                tx.wake_after(due - now)
            } else {
                let flags = s.events.take();
                dirty |= flags & events::SETTINGS != 0;
                s.event_due = None;
                s.reload_navigation(flags);
                s.refresh_pending |= flags & events::BOOKMARKS != 0;
                if flags & events::SETTINGS != 0 && s.settings.visible {
                    s.settings.open(&s.base);
                }
            }
        }
        if s.detail.is_none() {
            s.pdf.close();
        }
        dirty |= s.pdf.poll();
        dirty |= notes::navigation::poll(s, tx);
        dirty |= s.settings.poll(&s.base);
        dirty |= s.images.as_ref().is_some_and(cards::Images::take_changed);
        dirty |= s.media.as_ref().is_some_and(|media| media.poll(tx));
        if s.search_at.is_some_and(|t| t <= std::time::Instant::now()) {
            s.search_at = None;
            search_menu::refresh(s);
            dirty = true;
        }

        if let Some(r) = s.play_request.take() {
            dirty = true;
            s.playing = false;
            match r {
                Ok(v) => {
                    if let (Some(w), Ok(url)) = (
                        &s.wake,
                        s.base.join(&format!("/media/{}", field(&v, "path"))),
                    ) {
                        let mut media =
                            cards::Media::new(field(&v, "type"), url.to_string(), w.clone());
                        if let Some((id, _)) = &s.play_target
                            && let Some(v) = s
                                .detail
                                .iter()
                                .chain(&s.items)
                                .find(|v| field(v, "id") == id)
                        {
                            media.annotate(v);
                        }
                        s.media = Some(media);
                    }
                }
                Err(e) => s.error = e,
            }
        }
        while let Some(r) = s.post_update.as_ref().and_then(|writes| writes.results.try_recv().ok()) {
            dirty = true;
            match r {
                Ok((v, wrote_note)) => {
                    if wrote_note && let Some(pending) = s.pending_notes.get_mut(field(&v, "id")) {
                        pending.writes -= 1;
                    }
                    let listed = s.items.iter_mut().find(|post| post["id"] == v["id"]);
                    let pending = s.pending_grid.as_mut().and_then(|items| items.iter_mut().find(|post| post["id"] == v["id"]));
                    let open = s.detail.as_mut().filter(|post| post["id"] == v["id"]);
                    for post in listed.into_iter().chain(pending).chain(open) {
                        for key in ["tags", "note"] {
                            post[key] = v[key].clone();
                        }
                    }
                }
                Err((id, patch, message)) => {
                    if patch.get("note").is_some() && let Some(pending) = s.pending_notes.get_mut(&id) {
                        pending.writes -= 1;
                    }
                    if s.detail.as_ref().is_some_and(|v| v["id"] == id)
                        && patch["note"].as_str() == Some(&s.post_note.text)
                    {
                        s.post_note_dirty = true;
                    }
                    s.error = message;
                }
            }
        }
        if let Some(draft) = &mut s.add
            && let Some(r) = draft.saved.take()
        {
            dirty = true;
            draft.saving = false;
            match r {
                Ok(v) => {
                    s.add = None;
                    s.load(0);
                    if let Some(id) = v["id"].as_str() {
                        s.open(id)
                    }
                }
                Err(e) => draft.error = e,
            }
        }

        if let Some(result) = s.note_request.take() {
            dirty = true;
            match result {
                Ok(v)
                    if s.note_id.as_deref() == Some(field(&v, "id"))
                        && field(&v, "kind") == "folder" =>
                {
                    s.note_id = None;
                    s.note_nav.show_folder(field(&v, "id"));
                }
                Ok(v) if s.note_id.as_deref() == Some(field(&v, "id")) => {
                    s.notes = notes::NoteEditor::open(
                        s.base.as_str(),
                        field(&v, "id"),
                        field(&v, "title"),
                        field(&v, "markdown"),
                        field(&v, "icon"),
                    );
                    if let Some(w) = &s.wake {
                        s.notes.set_waker(w.clone())
                    }
                }
                Ok(_) => {}
                Err(e) => {
                    s.note_id = None;
                    s.error = e
                }
            }
        }
        if let Some(result) = s.facets_request.take() {
            dirty = true;
            match result {
                Ok(next) => s.facets = next,
                Err(e) => s.error = e,
            }
        }
        if let Some(result) = s.pages_request.take() {
            dirty = true;
            match result {
                Ok(next) => {
                    s.pages = next;
                    notes::navigation::refresh_graph(s);
                }
                Err(e) => s.error = e,
            }
        }
        if let Some(result) = s.plugins_request.take() {
            dirty = true;
            match result {
                Ok(plugins) => {
                    s.platform_icons = icons::platform_icons(&plugins);
                    s.plugins = plugins;
                }
                Err(e) => s.error = e,
            }
        }
        if let Some((offset, requested, result)) = s.listing.take() {
            dirty = true;
            s.busy = false;
            let refreshing = std::mem::take(&mut s.refreshing_list);
            match result {
                Ok(items) if refreshing && s.pending_grid.is_none() && items.len() == PAGE && !s.items.is_empty()
                    && let Some(start) = items.iter().position(|post| s.items.iter().any(|old| post["id"] == old["id"]))
                    && (s.mode != Mode::Grid || !s.grid_scrolled.get()
                        || (start == 0 && items.iter().zip(&s.items).all(|(a, b)| a["id"] == b["id"])))
                    && s.items.len() >= PAGE - start
                    && items[start..].iter().all(|new| s.items[..PAGE - start].iter().any(|old| old["id"] == new["id"])) => {
                    let mut page = items.into_iter();
                    if start > 0 {
                        s.items.splice(..0, page.by_ref().take(start));
                        s.library.invalidate_grid_from(0);
                    }
                    for (index, (old, new)) in s.items[start..].iter_mut().zip(page).enumerate() {
                        if *old != new {
                            *old = new;
                            s.library.invalidate_grid_from(start + index);
                        }
                    }
                }
                Ok(items) if refreshing && items.len() == PAGE && s.items.len() > PAGE => {
                    s.load_range(0, items, s.pending_grid.as_ref().unwrap_or(&s.items).len());
                }
                Ok(items) if offset == 0 && (refreshing || requested > PAGE)
                    && s.mode == Mode::Grid && s.grid_scrolled.get() => {
                    let seen: HashSet<_> = s.items.iter().map(|p| field(p, "id")).collect();
                    let tail = items.iter().rposition(|p| seen.contains(field(p, "id")));
                    if let Some(index) = tail {
                        s.items.extend_from_slice(&items[index + 1..]);
                    }
                    s.more = items.len() == requested;
                    s.pending_grid = Some(items);
                }
                Ok(items) if offset > 0 && let Some(latest) = s.pending_grid.as_mut() => {
                    let seen: HashSet<_> = s.items.iter().map(|p| field(p, "id")).collect();
                    let extra: Vec<_> = items.iter().filter(|p| !seen.contains(field(p, "id"))).cloned().collect();
                    s.items.extend(extra);
                    s.more = items.len() == requested;
                    latest.extend(items);
                }
                Ok(items) => {
                    if offset == 0 {
                        s.items.clear();
                        s.library.invalidate_grid_from(0);
                    }
                    s.more = items.len() == requested;
                    s.items.extend(items);
                }
                Err(_) => s.failed_offset = Some(offset),
            }
        }
        if (s.mode != Mode::Grid || !s.grid_scrolled.get()) && let Some(latest) = s.pending_grid.take() {
            s.items = latest;
            s.library.invalidate_grid_from(0);
            dirty = true;
        }
        if s.refresh_pending && !s.busy && s.failed_offset.is_none() {
            s.refresh_pending = false;
            s.load_range(0, Vec::new(), PAGE);
            s.refreshing_list = true;
        }
        if let Some(Ok(pages)) = s.detail_refs.take() {
            s.referenced_in = pages;
            dirty = true;
        }
        if let Some(result) = s.selected.take() {
            dirty = true;
            match result {
                Ok(v) => {
                    let mut v = v;
                    if let Some(original) = s.items.iter().find(|b| b["id"] == v["id"])
                        && let Some(moments) = original.get("moments")
                    {
                        v["moments"] = moments.clone();
                    }
                    if let Some(note) = s.pending_notes.get(field(&v, "id")) {
                        v["note"] = Value::String(note.text.clone());
                    }
                    s.pdf.open(&s.base, &v);
                    let changed_post = !s.detail.as_ref().is_some_and(|shown| shown["id"] == v["id"]);
                    if changed_post {
                        s.post_note = TextEdit::new(field(&v, "note"));
                        s.post_note_dirty = false;
                        s.post_tags = TextEdit::new("");
                    } else if !s.post_note_dirty && s.post_note.text != field(&v, "note") {
                        s.post_note = TextEdit::new(field(&v, "note"));
                    }
                    if s.detail.is_none() && s.mode == Mode::Table {
                        tx.animated();
                    }
                    s.post_route = Some((field(&v, "id").to_owned(), detail::Status::Ready));
                    s.detail = Some(v);
                    if changed_post {
                        s.referenced_in = Value::Null;
                        s.refresh_detail_refs();
                    }
                }
                Err(detail::Error::Removed) if s.detail.is_none() => s.close_detail(),
                Err(detail::Error::Removed) => {
                    s.detail = None;
                    if let Some((_, status)) = &mut s.post_route {
                        *status = detail::Status::Removed;
                    }
                }
                Err(detail::Error::Failed) => {
                    if let Some((_, status)) = &mut s.post_route {
                        *status = detail::Status::Failed;
                    }
                }
                Err(detail::Error::Refresh(error)) => {
                    if let Some((_, status)) = &mut s.post_route {
                        *status = detail::Status::RefreshFailed(error);
                    }
                }
            }
        }
        // A read already in flight can still contain the note from before its save.
        s.pending_notes.retain(|id, note| note.writes > 0 || matches!(&s.post_route,
            Some((open, detail::Status::Loading | detail::Status::Refreshing)) if open == id));
        dirty
    });
    spec.on_key = Some(|s, e, tx| {
        if s.settings.visible || s.add.is_some() || s.sidebar_open {
            return false;
        }
        if let Some(media) = &s.media {
            if media.overlay() {
                if e.key == rune::Key::Escape {
                    if media.fullscreen() {
                        media.leave_fullscreen(tx);
                    } else {
                        s.media = None;
                    }
                    return true;
                }
                return media.key(e, tx);
            }
            if tx.focus_within("native-video") && !tx.text_focused() && media.key(e, tx) {
                return true;
            }
        }
        if !tx.text_focused()
            && !s.settings.visible
            && s.add.is_none()
            && !e.mods.cmd
            && !e.mods.alt
            && !e.mods.ctrl
        {
            match &e.key {
                rune::Key::Text(k) if k == "a" => {
                    add::open(s, &[]);
                    tx.focus("add-url", true);
                    return true;
                }
                rune::Key::Text(k) if (k == "n" || k == "t") && let Some((id, _)) = &s.post_route => {
                    let field = if k == "n" { "detail-note" } else { "detail-tag-input" };
                    tx.scroll_into_view_in(format!("detail-scroll-{id}"), field);
                    tx.focus_when_shown(field, true);
                    return true;
                }
                rune::Key::Text(k) if k == "p" => {
                    notes::navigation::create_root(s, "page");
                    return true;
                }
                _ => {}
            }
        }
        let focus_search = match &e.key {
            rune::Key::Command('k') => true,
            rune::Key::Text(k) if k == "k" => e.mods.ctrl || e.mods.cmd,
            rune::Key::Text(k) if k == "/" => !tx.text_focused() && !(e.mods.cmd || e.mods.ctrl || e.mods.alt),
            _ => false,
        };
        if focus_search {
            tx.focus("search", true);
            s.query.set_selection(0, s.query.text.len());
            s.search_open = true;
            return true;
        }
        if library::keyboard(s, e, tx) {
            return true;
        }
        match &e.key {
            rune::Key::Escape if tx.focus_within("detail-note") || tx.focus_within("detail-tag-input") => tx.blur(),
            rune::Key::Escape if tx.focus_within("post-detail") && !tx.focus_within("post-sheet")
                && let Some((id, _)) = &s.post_route => {
                    tx.scroll_into_view_in("bookmarks", id);
                    tx.focus(id, true);
                }
            rune::Key::Escape if s.post_route.is_some() => s.close_detail(),
            _ => return false,
        }
        true
    });
    let mut app = rune::App::new(spec);
    #[cfg(target_os = "macos")]
    {
        app = app.font_smoothing(rune::FontSmoothing::Off);
    }
    if std::env::args_os().skip(1).any(|arg| arg == "--background") {
        app = app.open_inactive();
    }
    let result = app.try_run();
    notes::flush();
    result
}
