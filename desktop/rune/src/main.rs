mod add;
mod backend;
mod cards;
mod events;
mod icons;
mod library;
mod notes;
mod pdf;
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
struct State {
    library: library::Options,
    events: events::Events,
    event_due: Option<std::time::Instant>,
    pdf: pdf::PdfViewer,
    settings: settings::Settings,
    add: Option<add::Draft>,
    saving: bool,
    saved: Latest<Result<Value, String>>,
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
    post_tags: TextEdit,
    post_update: Latest<Result<Value, String>>,
    search_at: Option<std::time::Instant>,
    images: Option<cards::Images>,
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
    listing: Latest<Result<(usize, Vec<Value>), String>>,
    navigation: Latest<Result<(Value, Value, Value), String>>,
    selected: Latest<Result<Value, String>>,
    detail: Option<Value>,
    busy: bool,
    more: bool,
    error: String,
}
impl State {
    fn reload_navigation(&mut self) {
        self.navigation.request(self.base.clone(), |url| {
            Ok((
                get(url.join("api/facets").unwrap())?,
                get(url.join("api/pages").unwrap())?,
                get(url.join("api/plugins").unwrap())?,
            ))
        });
    }
    fn load(&mut self, offset: usize) {
        let mut url = self.base.join("api/bookmarks").unwrap();
        url.query_pairs_mut()
            .append_pair("limit", &PAGE.to_string())
            .append_pair("offset", &offset.to_string())
            .append_pair("format", "native")
            .append_pair("q", self.query.text.trim());
        if !self.sort.is_empty() {
            url.query_pairs_mut()
                .append_pair("sort", self.sort)
                .append_pair("dir", if self.desc { "desc" } else { "asc" });
        }
        if !self.scope.is_empty() {
            url.query_pairs_mut().append_pair("scope", &self.scope);
        }
        self.library.apply_filters(&mut url);
        self.busy = true;
        self.listing.request(url, move |url| {
            get(url)
                .and_then(|v| serde_json::from_value(v).map_err(|e| e.to_string()))
                .map(|v| (offset, v))
        });
    }
    fn choose(&mut self, scope: String) {
        self.play_request.cancel();
        self.playing = false;
        self.selected.cancel();
        self.note_request.cancel();
        self.media = None;
        self.play_target = None;
        self.note_nav.close_panel();
        self.note_id = None;
        self.scope = scope;
        self.detail = None;
        self.load(0);
    }
    fn open_note(&mut self, id: &str) {
        self.play_request.cancel();
        self.playing = false;
        self.selected.cancel();
        self.media = None;
        self.play_target = None;
        self.note_nav.close_panel();
        self.note_id = Some(id.into());
        self.detail = None;
        let mut url = self.base.join("api/pages/").unwrap();
        url.path_segments_mut().unwrap().pop_if_empty().push(id);
        self.note_request.request(url, get);
    }
    fn update_post(&mut self) {
        let Some(v) = &self.detail else { return };
        let mut url = self.base.join("api/bookmarks/").unwrap();
        url.path_segments_mut()
            .unwrap()
            .pop_if_empty()
            .push(field(v, "id"));
        let tags: Vec<_> = self
            .post_tags
            .text
            .split(',')
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .collect();
        self.post_update.request(
            (
                url,
                serde_json::json!({"tags":tags,"note":self.post_note.text}),
            ),
            |(url, data)| {
                ureq::patch(url.as_str())
                    .send_json(data)
                    .map_err(|e| e.to_string())?
                    .body_mut()
                    .read_json()
                    .map_err(|e| e.to_string())
            },
        );
    }
    fn save(&mut self) {
        let Some(draft) = &self.add else { return };
        if self.saving || (draft.url.text.trim().is_empty() && draft.files.is_empty()) {
            return;
        }
        self.saving = true;
        if !draft.files.is_empty() {
            self.saved.request(
                (self.base.join("api/files").unwrap(), draft.files.clone()),
                |(url, files)| add::upload(url, files),
            );
        } else {
            self.saved.request(
                (self.base.join("api/bookmarks").unwrap(), draft.bookmark()),
                |(url, input)| {
                    ureq::post(url.as_str())
                        .send_json(input)
                        .map_err(|e| e.to_string())?
                        .body_mut()
                        .read_json()
                        .map_err(|e| e.to_string())
                },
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
                let mut url = self.base.join("api/bookmarks/").unwrap();
                url.path_segments_mut().unwrap().pop_if_empty().push(id);
                let mut refresh = url.clone();
                refresh.path_segments_mut().unwrap().push("refresh");
                url.set_query(Some("format=native&view=detail"));
                self.selected.request(
                    (refresh, url, a.kind == "replies"),
                    |(refresh, url, replies)| {
                        ureq::post(refresh.as_str())
                            .send_json(serde_json::json!({"replies":replies}))
                            .map_err(|e| e.to_string())?;
                        get(url)
                    },
                );
            }
            _ => self.open(id),
        }
    }
    fn open(&mut self, id: &str) {
        self.play_request.cancel();
        self.playing = false;
        self.media = None;
        self.play_target = None;
        self.note_nav.close_panel();
        self.note_id = None;
        let mut url = self.base.join("api/bookmarks/").unwrap();
        url.path_segments_mut().unwrap().pop_if_empty().push(id);
        url.set_query(Some("format=native&view=detail"));
        self.selected.request(url, get);
    }
}
fn button(label: &str, active: bool, action: impl Fn(&mut State) + 'static) -> El {
    let t = tok::theme(true);
    let item = row()
        .h(34.)
        .px(10.)
        .items_center()
        .radius(7.)
        .child(text(label.to_string()).font(tok::type_::BODY).color(t.text));
    (if active { item.fill(t.card) } else { item }).on_press(action)
}
fn scope_button(s: &State, name: &str, scope: String, count: u64) -> El {
    let t = tok::theme(true);
    let item = row()
        .h(32.)
        .w_full()
        .items_center()
        .px(8.)
        .gap(8.)
        .radius(7.)
        .child(icons::scope(s, &scope))
        .child(
            text(name.to_string())
                .grow(1.)
                .font(tok::type_::BODY)
                .color(t.text),
        )
        .child(
            text(count.to_string())
                .font(tok::type_::LABEL)
                .color(t.text_secondary),
        );
    (if s.scope == scope {
        item.fill(t.card)
    } else {
        item
    })
    .on_press(move |s: &mut State| s.choose(scope.clone()))
}
fn item(s: &State, v: &Value, width: f32) -> El {
    let t = tok::theme(true);
    let id = field(v, "id").to_owned();
    {
        if let (Ok(node), Some(images)) = (
            <cards::CardNode as serde::Deserialize>::deserialize(&v["ui"]),
            &s.images,
        ) {
            let ctx = cards::CardContext {
                base_url: s.base.as_str().trim_end_matches('/'),
                images,
                scale: 2.,
                width,
                expanded: &s.expanded,
                key: &id,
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
            let container = col()
                .w(width)
                .padding(14.)
                .border(1., rune::color::hex("#282828").unwrap())
                .child(card);
            return if s.detail.as_ref().is_some_and(|d| std::ptr::eq(v, d)) || s.add.is_some() {
                container
            } else {
                container.on_press(move |s: &mut State| s.open(&id))
            };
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
    if s.mode == Mode::Grid {
        list = list.child(library::grid(s, width));
    } else {
        let table = s.mode == Mode::Table;
        if table {
            list = list.child(library::table_header(s, width));
        }
        if s.busy {
            list = list.child(text("Loading…").color(tok::theme(true).text_secondary));
        }
        list = list.child(
            col()
                .key(if table { "table-rows" } else { "feed-rows" })
                .w(width)
                .growth(rune::GrowthSpec::default())
                .virtual_rows(
                    s.items.len(),
                    if table { 38. } else { 240. },
                    |s: &State, i| field(&s.items[i], "id").into(),
                    move |s: &State, i| {
                        if table {
                            library::table_row(s, &s.items[i], width)
                        } else {
                            item(s, &s.items[i], width)
                        }
                    },
                ),
        );
    }
    list
}
fn view(s: &State, cx: &mut Cx<State>) -> El {
    let t = tok::theme(true);
    let scroll = ScrollSpec {
        stick_bottom: false,
    };
    let mut sidebar = col()
        .w(232.)
        .h_full()
        .padding(10.)
        .gap(4.)
        .scroll(scroll)
        .child({
            let asset = include_str!("../../../brand/final/lockup-horizontal-on-dark.svg");
            let mut brand = el().size(145., 30.).label("Bookmarkio");
            if let Some(images) = &s.images {
                let image = images.svg(asset, 145., 2.);
                brand = brand.pixels_fit(image.pixels(), rune::SurfaceFit::Fit);
            }
            brand
        })
        .child(
            row()
                .h(34.)
                .items_center()
                .px(10.)
                .radius(8.)
                .fill(rune::color::hex("#f5f5f5").unwrap())
                .child(text("＋  Add").color(rune::color::hex("#161616").unwrap()))
                .on_press_tx(|s: &mut State, tx| {
                    add::open(s, &[]);
                    tx.focus("add-url", true);
                }),
        )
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
        .child(notes::navigation::sidebar(s));
    for p in s.facets["plugins"].as_array().into_iter().flatten() {
        let id = field(p, "id");
        sidebar = sidebar.child(scope_button(
            s,
            field(p, "name"),
            id.into(),
            p["count"].as_u64().unwrap_or(0),
        ));
        for c in p["collections"].as_array().into_iter().flatten() {
            sidebar = sidebar.child(el().pl(18.).child(scope_button(
                s,
                field(c, "name"),
                format!("{id}/{}", field(c, "name")),
                c["count"].as_u64().unwrap_or(0),
            )));
        }
    }
    let sidebar = col()
        .w(232.)
        .h_full()
        .child(sidebar.grow(1.).shrink())
        .child(
            row()
                .h(42.)
                .items_center()
                .gap(8.)
                .px(10.)
                .child(icons::icon(s, "Settings"))
                .child(text("Settings").color(t.text))
                .on_press(|s: &mut State| s.settings.open(&s.base)),
        );
    let crumb = s
        .note_id
        .as_ref()
        .and_then(|id| s.pages.as_array()?.iter().find(|p| field(p, "id") == id));
    let mut toolbar =
        row()
            .items_center()
            .gap(5.)
            .h(50.)
            .px(12.)
            .children(crumb.map(|p| {
                text(format!("Notes   ›   {}", field(p, "title"))).color(t.text_secondary)
            }))
            .child(el().grow(1.))
            .child(
                text_input(&s.query, tok::type_::BODY)
                    .key("search")
                    .label("Search")
                    .w((cx.window_size().0 * 0.4).min(530.))
                    .h(34.)
                    .px(12.)
                    .radius(8.)
                    .fill(t.card)
                    .color(t.text)
                    .placeholder("Search", t.text_secondary)
                    .on_edit(|s: &mut State| &mut s.query)
                    .on_input_change(|s: &mut State, tx| {
                        let delay = std::time::Duration::from_millis(220);
                        s.search_at = Some(std::time::Instant::now() + delay);
                        tx.wake_after(delay);
                    })
                    .on_submit(|s: &mut State, _| {
                        s.search_at = None;
                        s.load(0)
                    }),
            )
            .child(el().grow(1.));
    if s.note_id.is_none() {
        toolbar = toolbar.child(library::filter_button(s));
        if s.mode == Mode::Grid {
            toolbar = toolbar.child(library::view_options(s));
        }
        for (name, mode) in [
            ("Feed", Mode::Feed),
            ("Table", Mode::Table),
            ("Grid", Mode::Grid),
        ] {
            let key = match mode {
                Mode::Feed => "LayoutList",
                Mode::Table => "Table2",
                Mode::Grid => "Grid2X2",
            };
            let control = el()
                .size(29., 29.)
                .radius(5.)
                .center()
                .label(name)
                .child(icons::icon(s, key));
            toolbar = toolbar.child(
                (if s.mode == mode {
                    control.fill(t.card)
                } else {
                    control
                })
                .on_press(move |s: &mut State| {
                    s.mode = mode;
                    let _ = rune::prefs::Prefs::open("Bookmarkio.Rune").set("view", &mode);
                }),
            );
        }
    }
    let available = (cx.window_size().0 - 268.).max(220.);
    let width = if s.detail.is_some() && available > 850. {
        available * 0.55 - 12.
    } else if s.mode == Mode::Feed {
        available.min(550.)
    } else {
        available
    };
    let mut list = col()
        .key("bookmarks")
        .grow(1.)
        .shrink()
        .w_full()
        .items_center()
        .scroll(scroll)
        .on_scroll_tail_gap_if(600., |s: &mut State, far| {
            if !far && s.more && !s.busy && s.note_id.is_none() && s.detail.is_none() {
                s.load(s.items.len());
                return true;
            }
            false
        });
    if let Some(panel) = notes::navigation::panel(s, available) {
        list = list.child(panel);
    } else if s.note_id.is_some() && s.note_request.is_pending() {
        list = list.child(text("Loading…").color(t.text_secondary));
    } else if s.note_id.is_some() {
        list = list.child(notes::view_with(
            &s.notes,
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
    } else if let Some(v) = &s.detail {
        list = list
            .child(button("Close", false, |s| {
                s.detail = None;
                s.media = None;
                s.play_target = None;
            }))
            .child(item(s, v, width))
            .children(s.pdf.view(width))
            .child(
                col()
                    .w(width)
                    .padding(16.)
                    .gap(8.)
                    .child(text("Tags").color(t.text_secondary))
                    .child(
                        text_input(&s.post_tags, tok::type_::BODY)
                            .label("Tags")
                            .placeholder("Add tags", t.text_secondary)
                            .color(t.text)
                            .on_edit(|s: &mut State| &mut s.post_tags)
                            .on_submit(|s: &mut State, _| s.update_post()),
                    )
                    .child(text("Note").color(t.text_secondary))
                    .child(
                        text_input(&s.post_note, tok::type_::BODY)
                            .label("Note")
                            .color(t.text)
                            .on_edit(|s: &mut State| &mut s.post_note)
                            .on_submit(|s: &mut State, _| s.update_post()),
                    )
                    .child(button("Save", false, |s| s.update_post())),
            );
    } else {
        list = timeline(s, list, width);
    }
    if s.detail.is_some() && s.note_id.is_none() && available > 850. {
        let left = (available * 0.45).max(320.);
        let feed = timeline(
            s,
            col().w(left).h_full().items_center().scroll(scroll),
            left,
        );
        list = row().grow(1.).shrink().w_full().child(feed).child(list);
    }
    if !s.error.is_empty() {
        list = list.child(text(s.error.clone()).color(t.text));
    }
    let mut filter_layer = Vec::new();
    let mut root = row()
        .w_full()
        .h_full()
        .padding(8.)
        .fill(rune::color::hex("#0d0d0d").unwrap())
        .child(sidebar)
        .child(
            col()
                .grow(1.)
                .shrink()
                .h_full()
                .radius(12.)
                .fill(rune::color::hex("#171717").unwrap())
                .child(toolbar)
                .children(library::filters(s, &mut filter_layer))
                .child(list),
        );
    root = root.children(filter_layer);
    if s.settings.visible {
        root = root.child(settings::view(s, cx.window_size()));
    }
    root = root.on_drop_files(|s: &mut State, files, _| add::open(s, files));
    if let Some(draft) = &s.add {
        root = root.child(add::view(s, draft));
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
        && (matches!(media, cards::Media::Image(_)) || media.fullscreen())
    {
        root = root.child(media.view(images, s.base.as_str(), 2., |s: &mut State| s.media = None));
    }
    root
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
            saving: false,
            saved: Latest::default(),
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
            post_tags: TextEdit::new(""),
            post_update: Latest::default(),
            search_at: None,
            images: None,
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
            listing: Latest::default(),
            navigation: Latest::default(),
            selected: Latest::default(),
            detail: None,
            busy: false,
            more: false,
            error: String::new(),
        },
        view,
    );
    spec.setup = Some(|s, w| {
        s.pdf.set_waker(w.clone());
        s.settings.set_waker(w.clone());
        s.note_nav.set_waker(w.clone());
        s.play_request.set_waker(w.clone());
        s.post_update.set_waker(w.clone());
        s.wake = Some(w.clone());
        s.saved.set_waker(w.clone());
        s.note_request.set_waker(w.clone());
        s.images = Some(cards::Images::new(w.clone()));
        s.listing.set_waker(w.clone());
        s.navigation.set_waker(w.clone());
        s.selected.set_waker(w.clone());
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
        }
        if let Some(id) = params.get("post") {
            s.open(id);
        } else if let Some(id) = params.get("page") {
            s.open_note(id);
        }
        s.events.connect(&s.base, w.clone());
        s.reload_navigation();
        s.load(0);
    });
    spec.poll = Some(|s, _, tx| {
        let mut dirty = s.notes.poll();
        dirty |= s.library.poll_filters(&s.base);
        dirty |= s.add.as_mut().is_some_and(add::Draft::poll);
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
                s.event_due = None;
                if flags & (events::BOOKMARKS | events::PAGES) != 0 {
                    s.reload_navigation();
                }
                if flags & events::BOOKMARKS != 0 && !s.busy {
                    s.load(0);
                }
                if flags & events::SETTINGS != 0 && s.settings.visible {
                    s.settings.open(&s.base);
                }
            }
        }
        if s.detail.is_none() {
            s.pdf.close();
        }
        dirty |= s.pdf.poll();
        dirty |= notes::navigation::poll(s);
        dirty |= s.settings.poll(&s.base);
        dirty |= s.images.as_ref().is_some_and(cards::Images::take_changed);
        dirty |= s.media.as_ref().is_some_and(|media| media.poll(tx));
        if s.search_at.is_some_and(|t| t <= std::time::Instant::now()) {
            s.search_at = None;
            s.load(0);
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
        if let Some(r) = s.post_update.take() {
            dirty = true;
            match r {
                Ok(v) => {
                    if s.detail.as_ref().is_some_and(|d| d["id"] == v["id"]) {
                        s.open(field(&v, "id"));
                    }
                }
                Err(e) => s.error = e,
            }
        }
        if let Some(r) = s.saved.take() {
            dirty = true;
            s.saving = false;
            match r {
                Ok(v) => {
                    s.add = None;
                    s.load(0);
                    if let Some(id) = v["id"].as_str() {
                        s.open(id)
                    }
                }
                Err(e) => s.error = e,
            }
        }

        if let Some(result) = s.note_request.take() {
            dirty = true;
            match result {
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
        if let Some(result) = s.navigation.take() {
            dirty = true;
            match result {
                Ok((f, p, plugins)) => {
                    s.facets = f;
                    s.pages = p;
                    s.plugins = plugins
                }
                Err(e) => s.error = e,
            }
        }
        if let Some(result) = s.listing.take() {
            dirty = true;
            s.busy = false;
            match result {
                Ok((offset, items)) => {
                    if offset == 0 {
                        s.items.clear();
                    }
                    s.more = items.len() == PAGE;
                    s.items.extend(items);
                    s.error.clear();
                }
                Err(e) => s.error = e,
            }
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
                    s.pdf.open(&s.base, &v);
                    s.post_note = TextEdit::new(field(&v, "note"));
                    s.post_tags = TextEdit::new(
                        v["tags"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(Value::as_str)
                            .collect::<Vec<_>>()
                            .join(", "),
                    );
                    s.detail = Some(v)
                }
                Err(e) => s.error = e,
            }
        }
        dirty
    });
    spec.on_key = Some(|s, e, tx| {
        if let Some(media) = &s.media {
            if e.key == rune::Key::Escape && media.fullscreen() {
                media.leave_fullscreen(tx);
                return true;
            }
            if !tx.text_focused() && !s.settings.visible && s.add.is_none() && media.key(e, tx) {
                return true;
            }
        }
        if library::keyboard(s, e, tx) {
            return true;
        }
        match &e.key {
            rune::Key::Escape if s.media.is_some() => s.media = None,
            rune::Key::Escape if s.add.is_some() => s.add = None,
            rune::Key::Escape if s.settings.visible => s.settings.visible = false,
            rune::Key::Escape if s.detail.is_some() => {
                s.selected.cancel();
                s.detail = None;
            }
            rune::Key::Text(key)
                if key == "/"
                    && !tx.text_focused()
                    && s.note_id.is_none()
                    && !s.settings.visible
                    && s.add.is_none() =>
            {
                tx.focus("search", true)
            }
            _ => return false,
        }
        true
    });
    let result = rune::App::new(spec).try_run();
    notes::flush();
    result
}
