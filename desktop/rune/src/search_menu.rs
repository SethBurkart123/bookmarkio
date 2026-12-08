use super::*;
use rune::{Align, Key, KeyEvent, Side, Tx};

#[derive(Clone)]
enum Pick {
    Filter(&'static str, String),
    Page(String),
    Post(String),
    Add,
    Settings,
    Sync,
}

struct Entry {
    group: &'static str,
    label: String,
    icon: String,
    detail: String,
    hint: String,
    action: Pick,
}

#[derive(Default)]
pub struct Suggestions {
    pages: Vec<Value>,
    posts: Vec<Value>,
    lookup: Latest<Result<(Vec<Value>, Vec<Value>), String>>,
    sync: Latest<Result<(), String>>,
}
impl Suggestions {
    pub fn set_waker(&self, w: rune::Waker) {
        self.lookup.set_waker(w.clone());
        self.sync.set_waker(w);
    }
    pub fn poll(&mut self, error: &mut String) -> bool {
        let mut changed = false;
        if let Some(v) = self.lookup.take() {
            changed = true;
            match v {
                Ok((p, b)) => {
                    self.pages = p;
                    self.posts = b
                }
                Err(e) => *error = e,
            }
        }
        if let Some(r) = self.sync.take() {
            changed = true;
            if let Err(e) = r {
                *error = e
            }
        }
        changed
    }
}
pub fn refresh(s: &mut State) {
    let q = s.query.text.trim();
    if q.is_empty() {
        s.suggestions.lookup.cancel();
        s.suggestions.posts.clear();
        s.suggestions.pages.clear();
        if !s.committed_query.is_empty() {
            s.committed_query.clear();
            s.load(0);
        }
        return;
    }
    let mut pages = s.base.join("api/pages").unwrap();
    pages.query_pairs_mut().append_pair("q", q);
    let mut posts = s.base.join("api/bookmarks").unwrap();
    posts
        .query_pairs_mut()
        .append_pair("q", q)
        .append_pair("limit", "5");
    if !s.scope.is_empty() {
        posts.query_pairs_mut().append_pair("scope", &s.scope);
    }
    s.library.apply_filters(&mut posts);
    s.suggestions.lookup.request((pages, posts), |(p, b)| {
        let pages = serde_json::from_value(get(p)?).map_err(|e| e.to_string())?;
        let posts = serde_json::from_value(get(b)?).map_err(|e| e.to_string())?;
        Ok((pages, posts))
    });
}
fn entries(s: &State) -> Vec<Entry> {
    let q = s.query.text.trim().to_lowercase();
    let mut entries = Vec::new();
    let counts = s.scope.is_empty() && s.library.filter_count() == 0;
    let mut add_filter =
        |key: &'static str, id: &str, title: &str, detail: &str, icon: &str, n: &Value| {
            if entries.len() >= 6
                || (key == "scope" && s.scope == id)
                || s.library.has_filter(key, id)
            {
                return;
            }
            let matches = format!("{detail} {title}").to_lowercase().contains(&q);
            if matches && (!q.is_empty() || key == "tag") {
                entries.push(Entry {
                    group: "Filters",
                    label: title.into(),
                    detail: detail.into(),
                    icon: icon.into(),
                    hint: if counts {
                        n.as_u64().map(|n| n.to_string()).unwrap_or_default()
                    } else {
                        String::new()
                    },
                    action: Pick::Filter(key, id.into()),
                });
            }
        };
    for t in s.facets["tags"].as_array().into_iter().flatten() {
        let name = field(t, "name");
        add_filter("tag", name, name, "", "Tag", &t["count"]);
    }
    for p in s.facets["plugins"].as_array().into_iter().flatten() {
        let id = field(p, "id");
        let title = field(p, "name");
        add_filter("scope", id, title, "", id, &p["count"]);
        let children = p["collections"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        if children.len() == 1 && children[0]["count"] == p["count"] {
            continue;
        }
        for c in children {
            let name = field(c, "name");
            add_filter(
                "scope",
                &format!("{id}/{name}"),
                name,
                title,
                "List",
                &c["count"],
            );
        }
    }
    if !q.is_empty() {
        for p in s.suggestions.pages.iter().take(5) {
            entries.push(Entry {
                group: "Pages",
                label: if field(p, "title").is_empty() {
                    "Untitled".into()
                } else {
                    field(p, "title").into()
                },
                detail: String::new(),
                hint: String::new(),
                icon: "FileText".into(),
                action: Pick::Page(field(p, "id").into()),
            });
        }
        for p in &s.suggestions.posts {
            let title = field(p, "title");
            let author = field(p, "author");
            let plugin = field(p, "plugin");
            let name = if !title.is_empty() {
                title
            } else if !author.is_empty() {
                author
            } else {
                plugin
            };
            let detail = if !title.is_empty() {
                author
            } else {
                field(p, "text").lines().next().unwrap_or_default()
            };
            entries.push(Entry {
                group: "Posts",
                label: name.into(),
                detail: detail.into(),
                hint: String::new(),
                icon: plugin.into(),
                action: Pick::Post(field(p, "id").into()),
            });
        }
    }
    for (label, icon, action) in [
        ("Add a link", "Plus", Pick::Add),
        ("Settings", "Settings", Pick::Settings),
        ("Sync all", "RefreshCw", Pick::Sync),
    ] {
        if label.to_lowercase().contains(&q)
            && (!matches!(action, Pick::Sync) || s.events.accounts().iter().any(ready))
        {
            entries.push(Entry {
                group: "Commands",
                label: label.into(),
                detail: String::new(),
                icon: icon.into(),
                hint: if matches!(action, Pick::Add) {
                    "A".into()
                } else {
                    String::new()
                },
                action,
            });
        }
    }
    entries
}
fn ready(v: &Value) -> bool {
    v["enabled"] == true && v["status"] == "idle"
}
fn choose(s: &mut State, pick: &Pick, tx: &mut Tx) {
    s.search_at = None;
    s.search_index = None;
    if let Pick::Filter(key, id) = pick {
        s.query = TextEdit::new("");
        s.committed_query.clear();
        s.library.pick_filter(key, id);
        s.choose(s.scope.clone());
        s.search_open = true;
        tx.focus("search", false);
        return;
    }
    s.search_open = false;
    tx.blur();
    match pick {
        Pick::Post(id) => s.open(id),
        Pick::Page(id) => notes::navigation::open(s, id),
        Pick::Settings => s.settings.open(&s.base),
        Pick::Add => {
            add::open(s, &[]);
            tx.focus("add-url", true);
        }
        Pick::Sync => {
            let urls = s
                .events
                .accounts()
                .iter()
                .filter(|v| ready(v))
                .map(|v| {
                    let mut u = s.base.join("api/accounts/").unwrap();
                    u.path_segments_mut()
                        .unwrap()
                        .pop_if_empty()
                        .push(field(v, "id"))
                        .push("sync");
                    u
                })
                .collect::<Vec<_>>();
            s.suggestions.sync.request(urls, |urls| {
                let mut result = Ok(());
                for url in urls {
                    if let Err(e) = ureq::post(url.as_str()).send_empty() {
                        result = Err(e.to_string());
                    }
                }
                result
            });
        }
        Pick::Filter(..) => unreachable!(),
    }
}
pub fn keyboard(s: &mut State, e: &KeyEvent, tx: &mut Tx) -> bool {
    if !s.search_open {
        if e.key == Key::Escape {
            tx.blur();
            return true;
        }
        return false;
    }
    match e.key {
        Key::Tab => {
            s.search_open = false;
            return false;
        }
        Key::Escape => {
            if s.query.text.is_empty() {
                s.search_open = false;
            } else {
                s.query = TextEdit::new("");
                s.search_index = None;
                refresh(s);
            }
        }
        Key::Down | Key::Up => {
            let n = entries(s).len();
            if n == 0 {
                return false;
            }
            let i = s
                .search_index
                .unwrap_or(if e.key == Key::Down { n - 1 } else { 0 });
            s.search_index = Some(if e.key == Key::Down {
                (i + 1) % n
            } else {
                (i + n - 1) % n
            });
            tx.scroll_into_view_in(
                "search-menu",
                &format!("search-choice-{}", s.search_index.unwrap()),
            );
        }
        Key::Enter => {
            let Some(item) = s.search_index.and_then(|i| entries(s).into_iter().nth(i)) else {
                return false;
            };
            choose(s, &item.action, tx);
        }
        _ => return false,
    }
    true
}
pub fn key_cap(key: &str) -> El {
    row()
        .h(18.)
        .min_w(18.)
        .px(4.)
        .radius(2.)
        .center()
        .fill(rune::color::hex("#303030").unwrap())
        .child(
            text(key.to_owned())
                .font(rune::TextStyle::new(11., 400.))
                .color(tok::theme(true).text_secondary),
        )
}

pub fn view(s: &State, width: f32) -> Option<El> {
    if !s.search_open {
        return None;
    }
    let entries = entries(s);
    if entries.is_empty() {
        return None;
    }
    let t = tok::theme(true);
    let mut panel = col()
        .key("search-menu")
        .w(width)
        .max_h(424.)
        .padding(4.)
        .fill(t.card)
        .radius(12.)
        .border(1., t.card_border)
        .scroll(ScrollSpec {
            stick_bottom: false,
        });
    let multiple_groups = entries
        .windows(2)
        .any(|pair| pair[0].group != pair[1].group);
    let mut group = "";
    for (i, e) in entries.into_iter().enumerate() {
        if multiple_groups && group != e.group {
            group = e.group;
            panel = panel.child(
                text(group)
                    .px(8.)
                    .py(4.)
                    .font(tok::type_::LABEL)
                    .color(t.text_secondary),
            );
        }
        let mut item = row()
            .key(format!("search-choice-{i}"))
            .h(32.)
            .items_center()
            .px(8.)
            .gap(8.)
            .radius(6.)
            .role("option")
            .label(e.label.clone())
            .child(if let Pick::Filter("tag", name) = &e.action {
                let tag = s.facets["tags"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|v| field(v, "name") == name)
                    .unwrap_or(&Value::Null);
                library::tag_mark(s, tag)
            } else if e.group == "Posts"
                || matches!(&e.action,Pick::Filter("scope",id) if !id.contains('/'))
            {
                icons::scope(s, &e.icon)
            } else {
                icons::icon(s, &e.icon)
            })
            .child(
                text(e.label)
                    .grow(1.)
                    .shrink()
                    .truncate()
                    .font(tok::type_::BODY)
                    .color(t.text),
            )
            .children((!e.detail.is_empty()).then(|| {
                text(e.detail)
                    .shrink()
                    .truncate()
                    .font(tok::type_::LABEL)
                    .color(t.text_secondary)
            }))
            .children((!e.hint.is_empty()).then(|| {
                if e.group == "Commands" {
                    key_cap(&e.hint)
                } else {
                    text(e.hint).font(tok::type_::LABEL).color(t.text_secondary)
                }
            }));
        if s.search_index == Some(i) {
            item = item.fill(rune::color::hex("#313131").unwrap());
        }
        panel = panel.child(
            item.hover_fill(rune::color::hex("#313131").unwrap())
                .on_hover_change(move |s: &mut State, inside, _| {
                    if inside {
                        s.search_index = Some(i);
                    }
                })
                .on_press_tx(move |s: &mut State, tx| choose(s, &e.action, tx)),
        );
    }
    panel = panel.on_any_press(|s: &mut State, _, p, _| {
        if p.x < 0. || p.x > p.w || p.y < -38. || p.y > p.h {
            s.search_open = false;
        }
    });
    Some(panel.anchored("search-box", Side::Bottom, Align::Start, 6.))
}
