use crate::{State, button, field, get};
use rune::{El, Latest, TextEdit, Waker, col, el, row, text, text_input, tok};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Default)]
enum Panel {
    #[default]
    Closed,
    Folder(String),
    Graph,
    Actions(String),
    Rename(String),
    Move(String),
    Delete(String),
    Create(Option<String>),
}
#[derive(Default)]
pub struct Navigation {
    panel: Panel,
    expanded: HashSet<String>,
    rename: TextEdit,
    graph: Value,
    wait_for_pages: bool,
    graph_current: Option<String>,
    layout: GraphLayout,
    graph_center: [f32; 2],
    graph_extent: [f32; 2],
    graph_viewport: Option<[f32; 2]>,
    bookmarks: bool,
    pan: [f32; 2],
    graph_scale: Option<f32>,
    graph_hover: Option<String>,
    loading: Latest<Result<Value, String>>,
    mutation: Latest<Result<(Value, Option<Value>), String>>,
}
impl Navigation {
    pub fn show_folder(&mut self, id: &str) {
        self.panel = Panel::Folder(id.to_owned());
    }
    pub fn browsing_graph(&self) -> bool {
        matches!(self.panel, Panel::Graph)
    }
    pub fn active(&self) -> bool {
        !matches!(self.panel, Panel::Closed)
    }
    pub fn folder_id(&self) -> Option<&str> {
        if let Panel::Folder(id) = &self.panel {
            Some(id)
        } else {
            None
        }
    }
    fn fit_graph(&mut self) {
        self.frame_graph();
        self.pan = [0.; 2];
        self.graph_scale = None;
    }
    fn frame_graph(&mut self) {
        let mut min = [f32::INFINITY; 2];
        let mut max = [f32::NEG_INFINITY; 2];
        for point in &self.layout.points {
            let point = point.map(|n| n as f32);
            for i in 0..2 {
                min[i] = min[i].min(point[i]);
                max[i] = max[i].max(point[i]);
            }
        }
        if !self.layout.points.is_empty() {
            self.graph_center = [(min[0] + max[0]) / 2., (min[1] + max[1]) / 2.];
            self.graph_extent = [(max[0] - min[0]).max(1.), (max[1] - min[1]).max(1.)];
        }
    }
    fn zoom(&mut self, x: f32, y: f32, current: f32, factor: f32) {
        let next = (current * factor).clamp(0.05, 8.);
        let scale = next / current;
        self.pan = [x - (x - self.pan[0]) * scale, y - (y - self.pan[1]) * scale];
        self.graph_scale = Some(next);
    }
    pub fn close_panel(&mut self) {
        self.panel = Panel::Closed;
    }
    pub fn set_waker(&self, w: Waker) {
        self.loading.set_waker(w.clone());
        self.mutation.set_waker(w);
    }
}

fn label(page: &Value) -> String {
    let name = field(page, "title");
    if name.is_empty() {
        "Untitled".to_owned()
    } else {
        name.to_owned()
    }
}
fn pages(s: &State) -> impl Iterator<Item = &Value> + Clone {
    s.pages.as_array().into_iter().flatten()
}
fn find<'a>(s: &'a State, id: &str) -> Option<&'a Value> {
    pages(s).find(|p| field(p, "id") == id)
}
fn folder(p: &Value) -> bool {
    field(p, "kind") == "folder"
}
pub fn breadcrumbs(s: &State) -> Vec<(String, String)> {
    let mut path = Vec::new();
    let mut id = s.note_id.as_deref().or_else(|| s.note_nav.folder_id());
    while let Some(page) = id.and_then(|id| find(s, id)) {
        let key = field(page, "id");
        if path.iter().any(|(seen, _)| seen == key) {
            break;
        }
        path.push((key.to_owned(), label(page)));
        id = page["parentId"].as_str();
    }
    path.reverse();
    path
}
pub fn breadcrumb_bar(s: &State) -> El {
    let mut bar = row().items_center().gap(2.);
    if s.note_id.is_none() && s.note_nav.folder_id().is_none() {
        return bar;
    }
    let theme = tok::theme(true);
    let path = breadcrumbs(s);
    let depth = path.len();
    for (i, (id, title)) in std::iter::once((String::new(), "Notes".to_owned()))
        .chain(path)
        .enumerate()
    {
        if depth > 3 && i > 1 && i < depth - 1 {
            if i == 2 {
                bar = bar.child(text("…").color(theme.text_secondary));
            }
            continue;
        }
        if i > 0 {
            bar = bar.child(crate::icons::icon(s, "ChevronRight"));
        }
        let mut crumb = row()
            .items_center()
            .h(28.)
            .px(4.)
            .gap(4.)
            .shrink()
            .min_w(0.)
            .radius(5.)
            .hover_fill(theme.card);
        if let Some(p) = find(s, &id) {
            let icon = if let Some(icon) = p["icon"].as_str().filter(|i| !i.is_empty()) {
                text(icon.to_owned())
            } else {
                crate::icons::icon(s, if folder(p) { "Folder" } else { "FileText" })
            };
            crumb = crumb.child(icon);
        }
        bar = bar.child(
            crumb
                .key(format!("note-crumb-{id}"))
                .label(title.clone())
                .role("button")
                .focusable(true)
                .child(
                    text(title)
                        .truncate()
                        .font(tok::type_::BODY)
                        .color(if i == depth {
                            theme.text
                        } else {
                            theme.text_secondary
                        }),
                )
                .on_press(move |s: &mut State| open(s, &id)),
        );
    }
    bar
}
pub fn create_actions(s: &State, compact: bool) -> El {
    let mut actions = row().items_center().gap(4.);
    for (kind, label, glyph) in [
        ("page", "New page", "Plus"),
        ("folder", "New folder", "FolderPlus"),
    ] {
        let parent = s.note_nav.folder_id().map(str::to_owned);
        let mut item = row()
            .h(28.)
            .px(5.)
            .gap(4.)
            .items_center()
            .radius(5.)
            .hover_fill(tok::theme(true).card)
            .key(format!("folder-create-{kind}"))
            .child(crate::icons::icon(s, glyph));
        if !compact {
            item = item.child(
                text(label)
                    .font(tok::type_::LABEL)
                    .color(tok::theme(true).text),
            );
        }
        actions = actions.child(
            item.label(label)
                .role("button")
                .focusable(true)
                .on_press(move |s: &mut State| create(s, parent.as_deref(), kind)),
        );
    }
    actions
}
pub fn create_root(s: &mut State, kind: &str) {
    create(s, None, kind)
}
pub fn create(s: &mut State, parent: Option<&str>, kind: &str) {
    let mut body = if kind.eq_ignore_ascii_case("folder") {
        json!({"kind":"folder","title":"New folder"})
    } else {
        json!({})
    };
    if let Some(id) = parent.filter(|s| !s.is_empty()) {
        body["parentId"] = json!(id);
    }
    mutate(s, "POST", None, body);
}
pub fn open(s: &mut State, id: &str) {
    s.sidebar_open = false;
    if id.is_empty() || find(s, id).is_some_and(folder) {
        s.note_id = None;
        s.note_request.cancel();
        s.close_detail();
        s.note_nav.show_folder(id);
    } else {
        s.open_note(id)
    }
}
fn mutate(s: &mut State, method: &'static str, id: Option<&str>, body: Value) {
    if s.note_nav.mutation.is_pending() {
        return;
    }
    let mut url = s.base.join("/api/pages").unwrap();
    if let Some(id) = id {
        url.path_segments_mut().unwrap().push(id);
    }
    let list = s.base.join("/api/pages").unwrap();
    s.note_nav
        .mutation
        .request((url, body), move |(url, body)| {
            let response = match method {
                "POST" => ureq::post(url.as_str()).send_json(body),
                "PATCH" => ureq::patch(url.as_str()).send_json(body),
                _ => ureq::delete(url.as_str()).call(),
            }
            .map_err(|e| e.to_string())?
            .body_mut()
            .read_json::<Value>()
            .map_err(|e| e.to_string())?;
            Ok((get(list)?, Some(response)))
        });
}
pub fn open_graph(s: &mut State) {
    s.sidebar_open = false;
    if !s.note_nav.browsing_graph() {
        s.note_nav.graph_current = s.note_id.take();
        s.note_nav.bookmarks = rune::prefs::Prefs::open("Bookmarkio.Rune")
            .get("graphBookmarks")
            .unwrap_or(false);
        s.note_request.cancel();
        s.close_detail();
        s.note_nav.pan = [0.; 2];
        s.note_nav.graph_scale = None;
        s.note_nav.graph_hover = None;
        s.note_nav.layout = GraphLayout::default();
    }
    s.note_nav.panel = Panel::Graph;
    s.note_nav.wait_for_pages = s.pages.is_null();
    if s.note_nav.wait_for_pages {
        return;
    }
    let mut url = s.base.join("/api/pages/graph").unwrap();
    url.query_pairs_mut().append_pair(
        "bookmarks",
        if s.note_nav.bookmarks {
            "true"
        } else {
            "false"
        },
    );
    s.note_nav.loading.request(url, get);
}
pub fn poll(s: &mut State, tx: &mut rune::Tx) -> bool {
    if s.note_nav.browsing_graph() && s.note_nav.wait_for_pages && !s.pages.is_null() {
        open_graph(s);
    }
    let mut changed = false;
    if let Some(result) = s.note_nav.loading.take() {
        changed = true;
        match result {
            Ok(graph) => {
                let n = &mut s.note_nav;
                n.layout = GraphLayout::new(&graph, &s.pages, &n.layout);
                n.graph = graph;
                if n.graph_scale.is_none() {
                    n.frame_graph();
                }
            }
            Err(e) => s.error = e,
        }
    }
    if s.note_nav.browsing_graph() && s.note_nav.layout.heat > 0.005 {
        let now = tx.clock();
        let n = &mut s.note_nav;
        if now >= n.layout.due {
            n.layout.tick();
            n.layout.due = n.layout.due.max(now - 0.015) + 1. / 60.;
            if n.graph_scale.is_none() {
                n.frame_graph();
            }
            changed = true;
        }
        if n.layout.heat > 0.005 {
            tx.wake_after(std::time::Duration::from_secs_f64(
                (n.layout.due - now).max(0.),
            ));
        }
    }
    if let Some(result) = s.note_nav.mutation.take() {
        changed = true;
        match result {
            Ok((list, response)) => {
                s.pages = list;
                if let Some(v) = response {
                    if let Some(id) = v["id"].as_str() {
                        if let Some(parent) = v["parentId"].as_str() {
                            s.note_nav.expanded.insert(parent.into());
                        }
                        open(s, id);
                    } else {
                        s.note_nav.close_panel();
                        if s.note_id.as_ref().is_some_and(|id| find(s, id).is_none()) {
                            s.note_id = None;
                        }
                    }
                }
            }
            Err(e) => s.error = e,
        }
    }
    changed
}
fn header(label: &str) -> El {
    text(label.to_owned())
        .font(tok::type_::TITLE)
        .color(tok::theme(true).text)
}
fn page_row(
    s: &State,
    p: &Value,
    depth: usize,
    inherited: bool,
    has_children: bool,
    expanded: bool,
) -> El {
    let id = field(p, "id").to_owned();
    let expandable = folder(p) || has_children;
    let t = tok::theme(true);
    let mut line = row()
        .key(format!("note-row-{id}"))
        .hover_group()
        .h(32.)
        .w_full()
        .px(6.)
        .pl(8. + 12. * depth.min(10) as f32)
        .gap(6.)
        .items_center()
        .radius(7.)
        .hover_fill(t.card);
    if s.note_id.as_ref() == Some(&id) || s.note_nav.folder_id() == Some(id.as_str()) {
        line = line.fill(t.card);
    }
    if expandable {
        let id = id.clone();
        let chevron = if expanded {
            "ChevronDown"
        } else {
            "ChevronRight"
        };
        line = line.child(
            crate::icons::icon(s, chevron)
                .on_press(move |s: &mut State| {
                    if !s.note_nav.expanded.remove(&id) {
                        s.note_nav.expanded.insert(id.clone());
                    }
                })
                .label("Expand or collapse"),
        );
    }
    let glyph = p["icon"]
        .as_str()
        .filter(|i| !i.is_empty())
        .map(|i| text(i.to_owned()))
        .unwrap_or_else(|| crate::icons::icon(s, if folder(p) { "Folder" } else { "FileText" }));
    let target = id.clone();
    line = line.child(
        row()
            .h(32.)
            .grow(1.)
            .min_w(0.)
            .items_center()
            .gap(8.)
            .child(glyph)
            .child(
                text(label(p))
                    .truncate()
                    .font(tok::type_::BODY)
                    .color(t.text),
            )
            .key(format!("page-{id}"))
            .on_press(move |s: &mut State| open(s, &target)),
    );
    if inherited || p["private"] == true {
        line = line.child(crate::icons::icon(s, "LockKeyhole").label("Private"));
    }
    line.child(
        crate::icons::icon(s, "Ellipsis")
            .group_opacity(0., 1.)
            .key(format!("page-actions-{id}"))
            .on_press(move |s: &mut State| s.note_nav.panel = Panel::Actions(id.clone()))
            .label("Page actions"),
    )
}
pub fn sidebar(s: &State) -> El {
    let t = tok::theme(true);
    let mut nav = col()
        .w_full()
        .child(
            row()
                .h(32.)
                .px(8.)
                .items_center()
                .child(
                    text("Notes")
                        .grow(1.)
                        .font(tok::type_::LABEL)
                        .color(t.text_secondary),
                )
                .child(
                    crate::icons::icon(s, "Plus")
                        .key("add-note")
                        .label("Add page or folder")
                        .on_press(|s: &mut State| s.note_nav.panel = Panel::Create(None)),
                ),
        )
        .child(
            row()
                .h(32.)
                .items_center()
                .gap(8.)
                .px(8.)
                .radius(7.)
                .hover_fill(t.card)
                .child(crate::icons::icon(s, "Waypoints"))
                .child(text("Graph").font(tok::type_::BODY).color(t.text))
                .fill(if s.note_nav.browsing_graph() {
                    t.card
                } else {
                    rune::Color::TRANSPARENT
                })
                .key("notes-graph")
                .on_press(open_graph),
        );
    let mut children: HashMap<&str, Vec<&Value>> = HashMap::new();
    for page in pages(s) {
        children
            .entry(field(page, "parentId"))
            .or_default()
            .push(page);
    }
    let mut path = breadcrumbs(s);
    path.pop();
    let ancestors: HashSet<_> = path.into_iter().map(|(id, _)| id).collect();
    let mut stack: Vec<_> = children
        .get("")
        .into_iter()
        .flatten()
        .rev()
        .map(|&p| (p, 0, false))
        .collect();
    while let Some((p, depth, private)) = stack.pop() {
        let id = field(p, "id");
        let expanded = s.note_nav.expanded.contains(id) || ancestors.contains(id);
        nav = nav.child(page_row(
            s,
            p,
            depth,
            private,
            children.contains_key(id),
            expanded,
        ));
        if expanded {
            stack.extend(
                children
                    .get(id)
                    .into_iter()
                    .flatten()
                    .rev()
                    .map(|&child| (child, depth + 1, private || p["private"] == true)),
            );
        }
    }
    nav
}
fn folder_contents(s: &State, id: &str, width: f32) -> El {
    let t = tok::theme(true);
    let mut items: Vec<_> = pages(s).filter(|p| field(p, "parentId") == id).collect();
    items.sort_by_key(|p| {
        (
            !folder(p),
            p["position"].as_i64().unwrap_or(0),
            field(p, "createdAt"),
        )
    });
    let mut body = col().w_full();
    if items.is_empty() {
        let parent = id.to_owned();
        return body
            .items_center()
            .padding(48.)
            .gap(16.)
            .child(
                col().h(52.).child(
                    el().size(36., 36.)
                        .center()
                        .radius(8.)
                        .border(1., t.card_border)
                        .fill(t.card)
                        .child(crate::icons::icon(s, "Folder")),
                ),
            )
            .child(
                text("Nothing here yet")
                    .font(tok::type_::BODY)
                    .color(t.text_secondary),
            )
            .child(
                row()
                    .gap(5.)
                    .px(10.)
                    .h(32.)
                    .radius(7.)
                    .items_center()
                    .fill(t.text)
                    .role("button")
                    .key("folder-empty-create")
                    .label("New page")
                    .focusable(true)
                    .child(text("+").color(t.bg))
                    .child(text("New page").font(tok::type_::BODY).color(t.bg))
                    .on_press(move |s: &mut State| create(s, Some(&parent), "page")),
            );
    }
    let path = breadcrumbs(s)
        .into_iter()
        .map(|(_, name)| name)
        .collect::<Vec<_>>()
        .join(" / ");
    let grid = matches!(s.mode, crate::Mode::Grid);
    let table = matches!(s.mode, crate::Mode::Table);
    let cols = if grid {
        crate::library::grid_columns(s, width)
    } else {
        1
    };
    let folder_col = 200_f32.min(width * 0.40);
    let date_col = 112_f32.min(width * 0.23);
    let date_cell = |value: String| {
        row()
            .w(date_col)
            .justify_end()
            .child(text(value).font(tok::type_::BODY).color(t.text_secondary))
    };
    if table {
        body = body.child(
            row()
                .px(12.)
                .h(34.)
                .items_center()
                .child(el().w(40.))
                .child(text("Title").grow(1.).color(t.text_secondary))
                .child(text("Folder").w(folder_col).color(t.text_secondary))
                .child(date_cell("Updated".into())),
        );
    }
    if grid {
        body = body.padding(8.).gap(8.);
    } else if !table {
        body = body.max_w(680.).self_center();
    }
    for chunk in items.chunks(cols) {
        let mut line = row().w_full().gap(if grid { 8. } else { 0. });
        for p in chunk {
            let id = field(p, "id").to_owned();
            let glyph = if let Some(icon) = p["icon"].as_str().filter(|s| !s.is_empty()) {
                text(icon.to_owned())
            } else {
                crate::icons::icon(s, if folder(p) { "Folder" } else { "FileText" })
            };
            let mut children = pages(s).filter(|c| field(c, "parentId") == id);
            let mut title = row().min_w(0.).gap(6.).items_center().child(
                text(label(p))
                    .truncate()
                    .shrink()
                    .font(tok::type_::BODY)
                    .color(t.text),
            );
            if folder(p) {
                title = title.child(
                    row()
                        .gap(3.)
                        .px(5.)
                        .h(20.)
                        .items_center()
                        .radius(5.)
                        .fill(t.card)
                        .child(crate::icons::icon(s, "Folder").size(12., 12.))
                        .child(
                            text(children.clone().count().to_string())
                                .font(tok::type_::LABEL)
                                .color(t.text_secondary),
                        ),
                );
            }
            let date = crate::library::date(field(p, "updatedAt"));
            let subtitle = if folder(p) {
                children
                    .by_ref()
                    .take(5)
                    .map(label)
                    .collect::<Vec<_>>()
                    .join(if grid { "\n" } else { " · " })
            } else {
                field(p, "excerpt").to_owned()
            };
            let item = if grid {
                let w = (width - 16. - 8. * (cols - 1) as f32) / cols as f32;
                col()
                    .w(w)
                    .padding(8.)
                    .gap(8.)
                    .child(
                        col()
                            .w_full()
                            .h((w - 16.) * 0.5625)
                            .clip_rounded(8.)
                            .fill(t.card)
                            .padding(12.)
                            .gap(8.)
                            .child(glyph)
                            .child(
                                text(subtitle)
                                    .max_lines(4)
                                    .font(tok::type_::LABEL)
                                    .color(t.text_secondary),
                            ),
                    )
                    .child(
                        row()
                            .w_full()
                            .items_center()
                            .child(title.grow(1.))
                            .children((!folder(p)).then(|| {
                                text(date).font(tok::type_::LABEL).color(t.text_secondary)
                            })),
                    )
            } else {
                let mut r = row()
                    .grow(1.)
                    .h(if table {
                        36.
                    } else if subtitle.is_empty() {
                        52.
                    } else {
                        74.
                    })
                    .px(if table { 12. } else { 16. })
                    .gap(if table { 0. } else { 12. })
                    .items_center()
                    .child(if table {
                        row().w(40.).child(glyph)
                    } else {
                        glyph
                    });
                let mut name = col().grow(1.).shrink().min_w(0.).gap(2.).child(title);
                if !table && !subtitle.is_empty() {
                    name = name.child(
                        text(subtitle)
                            .max_w((width.min(680.) - 126.).max(32.))
                            .truncate()
                            .font(tok::type_::BODY)
                            .color(t.text_secondary),
                    );
                }
                r = r.child(name);
                if table {
                    r = r
                        .child(
                            text(path.clone())
                                .w(folder_col)
                                .truncate()
                                .color(t.text_secondary),
                        )
                        .child(date_cell(date));
                } else if !folder(p) {
                    r = r.child(text(date).font(tok::type_::LABEL).color(t.text_secondary));
                }
                r
            };
            line = line.child(
                item.key(format!("folder-item-{id}"))
                    .hover_fill(t.card)
                    .on_press(move |s: &mut State| open(s, &id)),
            );
        }
        body = body.child(line);
        if !table && !grid {
            body = body.child(el().w_full().h(1.).fill(t.card_border));
        }
    }
    body
}

pub fn panel(s: &State, width: f32, height: f32) -> Option<El> {
    let n = &s.note_nav;
    let mut pane = col().w_full().gap(8.).padding(20.);
    match &n.panel {
        Panel::Closed => return None,
        Panel::Graph => return Some(graph(s, width, height)),
        Panel::Folder(id) => return Some(folder_contents(s, id, width)),
        Panel::Create(parent) => {
            for (name, is_folder) in [("Page", false), ("Folder", true)] {
                let parent = parent.clone();
                pane = pane.child(
                    button(name, false, move |s| {
                        let mut body = json!({});
                        if let Some(parent) = &parent {
                            body["parentId"] = json!(parent);
                        }
                        if is_folder {
                            body["kind"] = json!("folder");
                            body["title"] = json!("New folder");
                        }
                        mutate(s, "POST", None, body)
                    })
                    .key(format!("new-{name}")),
                );
            }
        }
        Panel::Actions(id) => {
            let p = find(s, id)?;
            pane = pane.child(header(&label(p)));
            let target = id.clone();
            pane = pane.child(button("Add page or folder", false, move |s| {
                s.note_nav.panel = Panel::Create(Some(target.clone()))
            }));
            let target = id.clone();
            pane = pane.child(button("Rename", false, move |s| {
                s.note_nav.rename = TextEdit::new(
                    find(s, &target)
                        .map(|p| field(p, "title"))
                        .unwrap_or_default(),
                );
                s.note_nav.panel = Panel::Rename(target.clone());
            }));
            let target = id.clone();
            pane = pane.child(button("Move to…", false, move |s| {
                s.note_nav.panel = Panel::Move(target.clone())
            }));
            let target = id.clone();
            let private = p["private"] == true;
            pane = pane.child(button(
                if private {
                    "Make visible to AI connections"
                } else {
                    "Make private"
                },
                false,
                move |s| mutate(s, "PATCH", Some(&target), json!({"private":!private})),
            ));
            let target = id.clone();
            pane = pane.child(button("Delete", false, move |s| {
                s.note_nav.panel = Panel::Delete(target.clone())
            }));
        }
        Panel::Rename(id) => {
            let target = id.clone();
            pane = pane.child(header("Rename")).child(
                text_input(&n.rename, tok::type_::BODY)
                    .single_line()
                    .key("page-name")
                    .color(tok::theme(true).text)
                    .on_edit(|s: &mut State| &mut s.note_nav.rename)
                    .on_submit(move |s: &mut State, _| {
                        mutate(
                            s,
                            "PATCH",
                            Some(&target),
                            json!({"title":s.note_nav.rename.text}),
                        )
                    }),
            );
            let target = id.clone();
            pane = pane.child(button("Save", false, move |s| {
                mutate(
                    s,
                    "PATCH",
                    Some(&target),
                    json!({"title":s.note_nav.rename.text}),
                )
            }));
        }
        Panel::Delete(id) => {
            pane = pane.child(header(&format!(
                "Delete “{}” and its contents?",
                find(s, id).map(label).unwrap_or_default()
            )));
            let target = id.clone();
            pane = pane.child(button("Delete", false, move |s| {
                mutate(s, "DELETE", Some(&target), Value::Null)
            }));
        }
        Panel::Move(id) => {
            pane = pane.child(header("Move to"));
            let target = id.clone();
            pane = pane.child(button("Top level", false, move |s| {
                mutate(s, "PATCH", Some(&target), json!({"parentId":null}))
            }));
            let mut descendants = HashSet::from([id.as_str()]);
            for p in pages(s) {
                let candidate = field(p, "id");
                if descendants.contains(field(p, "parentId")) {
                    descendants.insert(candidate);
                }
                if descendants.contains(candidate) {
                    continue;
                }
                let target = id.clone();
                let dest = candidate.to_owned();
                pane = pane.child(button(&label(p), false, move |s| {
                    mutate(s, "PATCH", Some(&target), json!({"parentId":dest}))
                }));
            }
        }
    }
    Some(pane.child(button("Close", false, |s| s.note_nav.close_panel())))
}
#[derive(Default)]
struct GraphLayout {
    indices: HashMap<String, usize>,
    points: Vec<[f64; 2]>,
    velocity: Vec<[f64; 2]>,
    links: Vec<(usize, usize, bool, f64)>,
    neighbors: Vec<HashSet<usize>>,
    held: Option<usize>,
    heat: f64,
    due: f64,
}

impl GraphLayout {
    fn new(graph: &Value, pages: &Value, old: &Self) -> Self {
        let pages = pages.as_array().into_iter().flatten();
        let ids: Vec<_> = graph["nodes"]
            .as_array()
            .into_iter()
            .flatten()
            .chain(pages.clone().filter(|p| folder(p)))
            .map(|n| field(n, "id"))
            .collect();
        let indices: HashMap<_, _> = ids
            .iter()
            .enumerate()
            .map(|(i, &id)| (id.to_string(), i))
            .collect();
        let folders: HashSet<_> = pages
            .clone()
            .filter(|p| folder(p))
            .map(|p| field(p, "id"))
            .collect();
        let edges: Vec<_> = graph["edges"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|e| (field(e, "from"), field(e, "to"), false))
            .chain(
                pages
                    .filter(|p| folders.contains(field(p, "parentId")))
                    .map(|p| (field(p, "parentId"), field(p, "id"), true)),
            )
            .filter_map(|(a, b, member)| Some((*indices.get(a)?, *indices.get(b)?, member)))
            .collect();
        let points: Vec<_> = ids
            .iter()
            .enumerate()
            .map(|(i, id)| {
                if let Some(&j) = old.indices.get(*id) {
                    return old.points[j];
                }
                let r = 10. * (i as f64 + 0.5).sqrt();
                let a = i as f64 * 2.39996;
                [r * a.cos(), r * a.sin()]
            })
            .collect();
        let mut near = vec![HashSet::new(); ids.len()];
        for &(a, b, _) in &edges {
            near[a].insert(b);
            near[b].insert(a);
        }
        let links = edges
            .into_iter()
            .map(|(a, b, member)| (a, b, member, 0.5 / near[a].len().min(near[b].len()) as f64))
            .collect();
        Self {
            indices,
            points,
            velocity: vec![[0.; 2]; ids.len()],
            links,
            neighbors: near,
            held: None,
            heat: if ids.is_empty() {
                0.
            } else if old.points.is_empty() {
                1.
            } else {
                0.3
            },
            due: 0.,
        }
    }
    fn tick(&mut self) {
        let heat = self.heat;
        self.heat *= 0.98;
        let points = &mut self.points;
        let velocity = &mut self.velocity;
        // A node can only repel neighbors within 200 graph units.
        let mut buckets: HashMap<(i32, i32), Vec<usize>> = HashMap::new();
        for (i, &[x, y]) in points.iter().enumerate() {
            let cell = ((x / 200.).floor() as i32, (y / 200.).floor() as i32);
            for bx in cell.0 - 1..=cell.0 + 1 {
                for by in cell.1 - 1..=cell.1 + 1 {
                    for &j in buckets.get(&(bx, by)).into_iter().flatten() {
                        let dx = x - points[j][0];
                        let dy = y - points[j][1];
                        let d2 = dx * dx + dy * dy;
                        if d2 > 40000. {
                            continue;
                        }
                        let f = 400. * heat / if d2 == 0. { 1. } else { d2 };
                        velocity[i][0] += dx * f;
                        velocity[j][0] -= dx * f;
                        velocity[i][1] += dy * f;
                        velocity[j][1] -= dy * f;
                    }
                }
            }
            buckets.entry(cell).or_default().push(i);
        }
        for &(i, j, _, strength) in &self.links {
            let dx = points[j][0] - points[i][0];
            let dy = points[j][1] - points[i][1];
            let d = dx.hypot(dy);
            let d = if d == 0. { 1. } else { d };
            let f = (d - 50.) / d * strength * heat;
            velocity[i][0] += dx * f;
            velocity[j][0] -= dx * f;
            velocity[i][1] += dy * f;
            velocity[j][1] -= dy * f;
        }
        for (i, (p, v)) in points.iter_mut().zip(velocity).enumerate() {
            for axis in 0..2 {
                v[axis] = (v[axis] - p[axis] * 0.02 * heat) * 0.6;
                if self.held != Some(i) {
                    p[axis] += v[axis];
                }
            }
        }
    }
}

fn graph(s: &State, width: f32, height: f32) -> El {
    let n = &s.note_nav;
    let theme = tok::theme(true);
    let toggle = |s: &mut State| {
        s.note_nav.bookmarks = !s.note_nav.bookmarks;
        let _ = rune::prefs::Prefs::open("Bookmarkio.Rune")
            .set("graphBookmarks", &s.note_nav.bookmarks);
        open_graph(s);
    };
    let controls = row()
        .gap(6.)
        .items_center()
        .pin(None, Some(12.), Some(12.), None)
        .child(
            rune_kit::Switch::new(n.bookmarks)
                .flat()
                .label("Bookmarks")
                .hide_label()
                .on_toggle(toggle)
                .build(&rune_kit::Kit::neutral(true))
                .key("graph-bookmarks"),
        )
        .child(
            text("Bookmarks")
                .font(tok::type_::LABEL)
                .color(theme.text_secondary)
                .on_press(toggle),
        )
        .child(
            el().size(28., 28.)
                .center()
                .radius(5.)
                .hover_fill(theme.card)
                .key("graph-fit")
                .label("Fit graph")
                .role("button")
                .focusable(true)
                .child(crate::icons::icon(s, "Maximize"))
                .on_press(|s: &mut State| s.note_nav.fit_graph()),
        );
    let shell = el()
        .w_full()
        .h_full()
        .on_layout(|s: &mut State, [_, _, width, height]| {
            s.note_nav.graph_viewport = Some([width, height])
        });
    let [width, height] = n.graph_viewport.unwrap_or([width, height]);
    let mut nodes: Vec<_> = n.graph["nodes"].as_array().into_iter().flatten().collect();
    nodes.extend(pages(s).filter(|p| folder(p)));
    if nodes.is_empty() {
        return shell
            .center()
            .child(header(if n.loading.is_pending() {
                "Loading…"
            } else {
                "No pages yet"
            }))
            .child(controls);
    }
    let (width, height) = (width.max(140.), height.max(120.));
    let radius = n.graph_scale.unwrap_or_else(|| {
        ((width - 96.) / n.graph_extent[0].max(1.))
            .min((height - 96.) / n.graph_extent[1].max(1.))
            .min(2.)
    });
    let points: Vec<_> = n
        .layout
        .points
        .iter()
        .map(|&[x, y]| {
            (
                width / 2. + n.pan[0] + radius * (x as f32 - n.graph_center[0]),
                height / 2. + n.pan[1] + radius * (y as f32 - n.graph_center[1]),
            )
        })
        .collect();
    let mut canvas = el()
        .key("graph-canvas")
        .role("group")
        .label("Graph of pages, folders, and references")
        .focusable(true)
        .on_key(move |s: &mut State, e, _| {
            let n = &mut s.note_nav;
            match &e.key {
                rune::Key::Left => n.pan[0] += 60.,
                rune::Key::Right => n.pan[0] -= 60.,
                rune::Key::Up => n.pan[1] += 60.,
                rune::Key::Down => n.pan[1] -= 60.,
                rune::Key::Text(k) if k == "+" || k == "=" => n.zoom(0., 0., radius, 1.25),
                rune::Key::Text(k) if k == "-" => n.zoom(0., 0., radius, 0.8),
                _ => return false,
            }
            n.graph_scale.get_or_insert(radius);
            true
        })
        .w_full()
        .h(height)
        .clip_rounded(0.0)
        .on_drag(move |s: &mut State, d, _| {
            if matches!(d.phase, rune::Phase::Move) {
                s.note_nav.graph_scale.get_or_insert(radius);
            }
            if matches!(d.phase, rune::Phase::Down) {
                d.set_data_xy(s.note_nav.pan)
            }
            let [x, y] = d.data_xy();
            s.note_nav.pan = [x + d.dx, y + d.dy];
        })
        .on_wheel(move |s: &mut State, e, _| {
            s.note_nav.zoom(
                e.x - width / 2.,
                e.y - height / 2.,
                radius,
                (e.dy * if e.mods.ctrl { 0.01 } else { 0.002 }).exp(),
            );
            true
        })
        .on_magnify(move |s: &mut State, e, _| {
            s.note_nav.zoom(
                e.x - width / 2.,
                e.y - height / 2.,
                radius,
                (1. + e.delta).max(0.05),
            );
            true
        });
    let hover = n.graph_hover.as_deref();
    let hovered_index = hover.and_then(|id| n.layout.indices.get(id));
    for &(a, b, membership, _) in &n.layout.links {
        let ((x, y), (u, v)) = (points[a], points[b]);
        let (dx, dy) = (u - x, v - y);
        let len = dx.hypot(dy);
        let edge = el()
            .absolute((x + u - len) / 2., (y + v) / 2.)
            .w(len)
            .h(1.)
            .rotate(dy.atan2(dx));
        let stroke = if hovered_index == Some(&a) || hovered_index == Some(&b) {
            rune_kit::Kit::neutral(true).c.text_accent.alpha(0.9)
        } else {
            theme
                .text_secondary
                .alpha(if hover.is_some() { 0.08 } else { 0.3 })
        };
        canvas = canvas.child(if membership {
            edge.border(1., stroke).border_dash(4., 4.)
        } else {
            edge.fill(stroke)
        });
    }
    for p in nodes {
        let id = field(p, "id").to_owned();
        let Some(&index) = n.layout.indices.get(id.as_str()) else {
            continue;
        };
        let (x, y) = points[index];
        let bookmark = field(p, "kind") == "bookmark";
        let drag_id = id.clone();
        let is_folder = folder(p);
        let linked = &n.layout.neighbors[index];
        let highlighted = hover == Some(id.as_str());
        let adjacent = hovered_index.is_none_or(|h| highlighted || linked.contains(h));
        let opacity = if adjacent { 1. } else { 0.2 };
        let diameter = ((if is_folder || bookmark { 5. } else { 4. })
            + (linked.len() as f32).sqrt() * 1.5)
            * 2.
            * radius;
        let mut dot = el()
            .absolute(x - diameter / 2., y - diameter / 2.)
            .size(diameter, diameter)
            .radius(if is_folder || bookmark {
                diameter / 6.
            } else {
                diameter / 2.
            })
            .fill(if highlighted {
                rune_kit::Kit::neutral(true).c.text_accent
            } else if bookmark {
                theme.bg
            } else if hover.is_some() {
                theme.text
            } else {
                theme.text_secondary
            });
        if bookmark {
            dot = dot.center().border(1., theme.text_secondary).child(
                crate::icons::scope(s, field(p, "plugin")).scale((diameter * 0.65 / 16.).max(0.05)),
            );
        }
        canvas = canvas.child(dot.opacity(opacity));
        if n.graph_current.as_deref() == Some(&id) {
            canvas = canvas.child(
                el().absolute(x - diameter / 2. - 3., y - diameter / 2. - 3.)
                    .size(diameter + 6., diameter + 6.)
                    .radius(diameter / 2. + 3.)
                    .border(2., rune_kit::Kit::neutral(true).c.text_accent),
            );
        }
        let text_opacity = if highlighted || is_folder {
            1.
        } else {
            ((radius - 1.2) / 0.6).clamp(0., 1.)
        };
        if text_opacity > 0. {
            let title = label(p);
            let title = if title.chars().count() > 40 {
                format!("{}…", title.chars().take(39).collect::<String>())
            } else {
                title
            };
            canvas = canvas.child(
                text(title)
                    .absolute(x - 150., y + diameter / 2. + 1.)
                    .w(300.)
                    .align(rune::Align::Center)
                    .font(rune::TextStyle::new(12., 400.))
                    .truncate()
                    .color(if highlighted {
                        theme.text
                    } else {
                        theme.text_secondary
                    })
                    .opacity(opacity * text_opacity),
            );
        }
        let hit = diameter + 8.;
        let hover_id = id.clone();
        let item = el()
            .absolute(x - hit / 2., y - hit / 2.)
            .size(hit, hit)
            .cursor(rune::Cursor::Pointer)
            .key(format!("graph-node-{id}"))
            .role("button")
            .label(label(p))
            .focusable(true)
            .on_hover_change(move |s: &mut State, inside, _| {
                if inside {
                    s.note_nav.graph_hover = Some(hover_id.clone());
                } else if s.note_nav.graph_hover.as_ref() == Some(&hover_id) {
                    s.note_nav.graph_hover = None;
                }
            })
            .drag_threshold(4.)
            .on_drag(move |s: &mut State, d, _| {
                let n = &mut s.note_nav;
                let Some(&index) = n.layout.indices.get(&drag_id) else {
                    return;
                };
                match d.phase {
                    rune::Phase::Down => {
                        d.set_data_xy(n.layout.points[index].map(|v| v as f32));
                        n.layout.held = Some(index);
                    }
                    rune::Phase::Move => {
                        let [x, y] = d.data_xy();
                        n.graph_scale.get_or_insert(radius);
                        n.layout.points[index] =
                            [(x + d.dx / radius) as f64, (y + d.dy / radius) as f64];
                        n.layout.heat = n.layout.heat.max(0.3);
                    }
                    rune::Phase::Up => n.layout.held = None,
                }
            })
            .on_press(move |s: &mut State| {
                if bookmark {
                    s.note_nav.close_panel();
                    s.open(&id)
                } else {
                    open(s, &id)
                }
            });
        canvas = canvas.child(item);
    }
    shell.child(canvas).child(controls)
}
