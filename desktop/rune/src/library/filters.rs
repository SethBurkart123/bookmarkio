use super::*;
use rune_kit::{DateField, DateFieldState, DateValue};

#[derive(Default)]
pub(super) struct Filters {
    values: Vec<(String, String)>,
    show_all_tags: bool,
    edit: Option<Editor>,
}

struct Editor {
    key: String,
    input: TextEdit,
    range: [DateFieldState; 2],
    matches: Vec<Value>,
    suggestions: Latest<Vec<Value>>,
    error: bool,
}

impl Filters {
    pub(super) fn dismiss(&mut self) -> bool {
        self.edit.take().is_some()
    }
    fn contains(&self, key: &str, value: &str) -> bool {
        self.values.iter().any(|(k, v)| k == key && v == value)
    }

    fn toggle(&mut self, key: &str, value: &str) {
        if let Some(i) = self.values.iter().position(|(k, v)| k == key && v == value) {
            self.values.remove(i);
        } else {
            self.values.push((key.into(), value.into()));
        }
    }
}

impl Options {
    pub(crate) fn clear_filters(&mut self) {
        self.filters.values.clear();
    }
    pub(crate) fn filter_count(&self) -> usize {
        self.filters.values.len()
    }
    pub(crate) fn has_filter(&self, key: &str, value: &str) -> bool {
        self.filters.contains(key, value)
    }
    pub(crate) fn pick_filter(&mut self, key: &str, value: &str) {
        if !self.has_filter(key, value) {
            self.filters.toggle(key, value);
        }
    }

    pub fn filter_creator(&mut self, author: &str) {
        self.filters
            .values
            .retain(|(key, _)| !matches!(key.as_str(), "author" | "authorHas"));
        self.filters.values.push(("author".into(), author.into()));
    }
    pub fn apply_filters(&self, url: &mut Url) {
        for (key, value) in &self.filters.values {
            url.query_pairs_mut().append_pair(key, value);
        }
    }
}

fn name(key: &str) -> &str {
    match key {
        "scope" => "Platform is",
        "notScope" => "Platform is not",
        "tag" => "Tag is",
        "notTag" => "Tag is not",
        "author" => "Author is",
        "authorHas" => "Author contains",
        "posted" => "Posted",
        "saved" => "Saved",
        "media" => "Media is",
        _ => key,
    }
}
fn single(key: &str) -> bool {
    matches!(key, "author" | "authorHas" | "posted" | "saved")
}
fn dates(key: &str) -> bool {
    matches!(key, "posted" | "saved")
}

fn edit(s: &mut State, key: &str, tx: &mut rune::Tx) {
    let old = s
        .library
        .filters
        .values
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
        .unwrap_or("");
    let (a, b) = if dates(key) {
        old.split_once("..").unwrap_or(("", ""))
    } else {
        (old, "")
    };
    s.library.filters.edit = Some(Editor {
        key: key.into(),
        input: TextEdit::new(a),
        range: [a, b].map(|day| DateFieldState::new(DateValue::parse(day))),
        matches: Vec::new(),
        suggestions: Latest::default().debounce(std::time::Duration::from_millis(180)),
        error: false,
    });
    if !dates(key) {
        let editor = s.library.filters.edit.as_mut().unwrap();
        if let Some(w) = &s.wake {
            editor.suggestions.set_waker(w.clone());
        }
        tx.focus("filter-value", true);
    }
}

fn commit(s: &mut State) {
    let Some(editor) = s.library.filters.edit.as_mut() else {
        return;
    };
    let key = editor.key.clone();
    let value = if dates(&key) {
        let [a, b] = editor.range.each_ref().map(DateFieldState::value);
        if a.zip(b).is_some_and(|(a, b)| a > b) {
            editor.error = true;
            return;
        }
        if a.is_none() && b.is_none() {
            String::new()
        } else {
            format!(
                "{}..{}",
                a.map(|d| d.to_string()).unwrap_or_default(),
                b.map(|d| d.to_string()).unwrap_or_default()
            )
        }
    } else {
        editor.input.text.trim().to_owned()
    };
    s.library.filters.values.retain(|(k, _)| {
        if matches!(key.as_str(), "author" | "authorHas") {
            k != "author" && k != "authorHas"
        } else {
            k != &key
        }
    });
    if !value.is_empty() {
        s.library.filters.values.push((key, value));
    }
    s.library.filters.edit = None;
    s.load(0);
}

fn choices(s: &State, key: &str, items: &[(String, String)]) -> PopupMenu {
    PopupMenu::new().items(items.iter().map(|(value, label)| {
        PopupItem::new(format!("{key}:{value}"), label)
            .checked(s.library.filters.contains(key, value))
    }))
}

pub fn filter_button(s: &State) -> El {
    el().key("library-filter")
        .role("button")
        .label("Filter")
        .focusable(true)
        .size(30., 30.)
        .center()
        .radius(6.)
        .cursor(rune::Cursor::Pointer)
        .child(icons::icon(s, "ListFilter"))
        .on_press_tx(|s: &mut State, tx| {
            let mut scopes = Vec::new();
            for p in s.facets["plugins"].as_array().into_iter().flatten() {
                let (id, title) = (field(p, "id"), field(p, "name"));
                scopes.push((id.into(), title.into()));
                for c in p["collections"].as_array().into_iter().flatten() {
                    let name = field(c, "name");
                    scopes.push((format!("{id}/{name}"), format!("{title} › {name}")));
                }
            }
            let tags = s.facets["tags"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|v| {
                    let name = field(v, "name");
                    (name.to_string(), name.to_string())
                })
                .collect::<Vec<_>>();
            let operators = |key, negative, choices_: &[_]| {
                PopupMenu::new()
                    .submenu("Is", choices(s, key, choices_))
                    .submenu("Is not", choices(s, negative, choices_))
            };
            let menu = PopupMenu::new()
                .submenu("Platform", operators("scope", "notScope", &scopes))
                .submenu_enabled("Tags", operators("tag", "notTag", &tags), !tags.is_empty())
                .submenu(
                    "Author",
                    PopupMenu::new()
                        .item(PopupItem::new("author", "Is…"))
                        .item(PopupItem::new("authorHas", "Contains…")),
                )
                .item(PopupItem::new("posted", "Posted…"))
                .item(PopupItem::new("saved", "Saved…"))
                .submenu(
                    "Media",
                    choices(
                        s,
                        "media",
                        &[
                            ("image".into(), "Image".into()),
                            ("video".into(), "Video".into()),
                        ],
                    ),
                );
            tx.popup_menu(menu, "library-filter", |s: &mut State, result, tx| {
                let Some(id) = result else { return };
                if let Some((key, val)) = id.split_once(':') {
                    s.library.filters.toggle(key, val);
                    s.load(0);
                } else if single(id) {
                    edit(s, id, tx);
                }
            });
        })
}

impl Options {
    pub fn poll_filters(&mut self, base: &Url) -> bool {
        let Some(editor) = &mut self.filters.edit else {
            return false;
        };
        if dates(&editor.key) {
            return false;
        }
        let mut url = base.join("/api/creators").unwrap();
        editor
            .suggestions
            .request_if_changed(&editor.input.text, move |q| {
                url.query_pairs_mut()
                    .append_pair("q", &q)
                    .append_pair("limit", "5");
                get(url)
                    .ok()
                    .and_then(|v| v.as_array().cloned())
                    .unwrap_or_default()
            });
        if let Some(hits) = editor.suggestions.take() {
            editor.matches = hits;
            return true;
        }
        false
    }
}

pub fn filters(s: &State, layer: &mut Vec<El>) -> Option<El> {
    let f = &s.library.filters;
    if f.values.is_empty() && f.edit.is_none() && s.scope.is_empty() {
        return None;
    }
    let mut bar = row()
        .w_full()
        .items_center()
        .flex_wrap()
        .gap(6.)
        .px(12.)
        .py(6.);
    let values = (!s.scope.is_empty())
        .then_some(("sidebar", s.scope.as_str()))
        .into_iter()
        .chain(f.values.iter().map(|(k, v)| (k.as_str(), v.as_str())));
    for (key, value) in values {
        let title = if key == "sidebar" {
            "Platform is"
        } else {
            name(key)
        };
        let (k, v) = (key.to_string(), value.to_string());
        let mut chip = row()
            .h(26.)
            .items_center()
            .px(6.)
            .radius(6.)
            .gap(6.)
            .border(1., rune::color::hex("#373737").unwrap());
        let mut label = label(format!("{title}  {value}"), 12., 400., false);
        if single(key) {
            let k = k.clone();
            label = label
                .role("button")
                .focusable(true)
                .on_press_tx(move |s: &mut State, tx| edit(s, &k, tx));
        }
        chip = chip.child(label).child(
            el().size(18., 22.)
                .center()
                .focusable(true)
                .role("button")
                .label(format!("Remove {title} {value}"))
                .child(text("×").color(tok::theme(true).text_secondary))
                .on_press(move |s: &mut State| {
                    if k == "sidebar" {
                        s.scope.clear();
                    } else {
                        s.library.filters.toggle(&k, &v);
                    }
                    s.load(0);
                }),
        );
        bar = bar.child(chip);
    }
    if let Some(e) = &f.edit {
        let date = dates(&e.key);
        let theme = tok::theme(true);
        bar = bar.child(label(name(&e.key), 13., 500., false));
        if date {
            let today = OffsetDateTime::now_local().unwrap_or_else(|_| OffsetDateTime::now_utc());
            for (i, field) in e.range.iter().enumerate() {
                if i == 1 {
                    bar = bar.child(label("to", 12., 400., true));
                }
                let field = DateField::new(field)
                    .key(if i == 0 { "filter-from" } else { "filter-to" })
                    .label(if i == 0 { "From date" } else { "To date" })
                    .today(DateValue::new(today.year(), today.month() as u8, today.day()).unwrap())
                    .allow_empty(true)
                    .width(Some(150.))
                    .height(28.)
                    .on_edit(move |s: &mut State| {
                        &mut s.library.filters.edit.as_mut().unwrap().range[i]
                    });
                bar = bar.child(field.build(&Kit::neutral(true), layer));
            }
        } else {
            bar = bar.child(
                text_input(&e.input, tok::type_::BODY)
                    .key("filter-value")
                    .label("Author")
                    .w(190.)
                    .px(7.)
                    .h(28.)
                    .radius(5.)
                    .fill(theme.card)
                    .color(theme.text)
                    .placeholder("Author", theme.text_secondary)
                    .on_edit(|s: &mut State| &mut s.library.filters.edit.as_mut().unwrap().input)
                    .on_submit(|s: &mut State, _| commit(s)),
            );
        }
        bar = bar
            .child(button("Apply", false, commit))
            .child(button("Cancel", false, |s| s.library.filters.edit = None));
        if !date && !e.matches.is_empty() {
            let mut choices = row().w_full().flex_wrap().gap(5.);
            for hit in &e.matches {
                let Some(author) = hit["author"].as_str() else {
                    continue;
                };
                let name = author.to_owned();
                choices = choices.child(button(author, false, move |s| {
                    if let Some(editor) = &mut s.library.filters.edit {
                        editor.input = TextEdit::new(&name);
                    }
                    commit(s);
                }));
            }
            bar = bar.child(choices);
        }
        if e.error {
            bar = bar.child(label(
                "Enter valid dates in chronological order.",
                12.,
                400.,
                false,
            ));
        }
    }
    Some(bar)
}
pub(super) fn apply_tag(s: &mut State, tag: &str) {
    if !s.library.filters.contains("tag", tag) {
        s.library.filters.toggle("tag", tag);
    }
    s.load(0);
}

pub fn tag_mark(tag: &Value) -> El {
    let tint = match field(tag, "color") {
        "red" => "#fb2c36",
        "orange" => "#ff6900",
        "yellow" => "#ffb900",
        "green" => "#00c950",
        "teal" => "#00bba7",
        "blue" => "#2b7fff",
        "purple" => "#8e51ff",
        "pink" => "#f6339a",
        "gray" => "#a1a1a1",
        _ => "#646464",
    };
    row().size(16., 16.).items_center().justify_center().child(
        el().size(8., 8.)
            .radius(4.)
            .fill(rune::color::hex(tint).unwrap()),
    )
}

pub fn sidebar_tags(s: &State) -> Option<El> {
    let tags = s.facets["tags"].as_array()?;
    let tags = tags
        .iter()
        .filter(|v| {
            v["count"].as_u64().unwrap_or(0) > 0 || s.library.has_filter("tag", field(v, "name"))
        })
        .collect::<Vec<_>>();
    if tags.is_empty() {
        return None;
    }
    let theme = tok::theme(true);
    let mut group = col().pt(16.).child(
        row()
            .key("tags-heading")
            .h(32.)
            .px(8.)
            .items_center()
            .gap(6.)
            .role("button")
            .label("Tags")
            .child(
                text("Tags")
                    .font(tok::type_::LABEL)
                    .color(theme.text_secondary),
            )
            .child(icons::icon(
                s,
                if s.folded.contains("__tags") {
                    "ChevronRight"
                } else {
                    "ChevronDown"
                },
            ))
            .on_press(|s: &mut State| {
                if !s.folded.remove("__tags") {
                    s.folded.insert("__tags".into());
                }
                let _ =
                    rune::prefs::Prefs::open("Bookmarkio.Rune").set("foldedPlatforms", &s.folded);
            }),
    );
    if s.folded.contains("__tags") {
        return Some(group);
    }
    for (i, tag) in tags.iter().enumerate() {
        let name = field(tag, "name").to_owned();
        let selected = s.library.has_filter("tag", &name);
        if i >= 8 && !selected && !s.library.filters.show_all_tags {
            continue;
        }
        let mut item = row()
            .key(format!("sidebar-tag-{name}"))
            .h(32.)
            .px(8.)
            .items_center()
            .gap(8.)
            .radius(7.)
            .role("button")
            .label(name.clone())
            .child(tag_mark(tag))
            .child(
                text(name.clone())
                    .grow(1.)
                    .truncate()
                    .font(tok::type_::BODY)
                    .color(theme.text),
            )
            .child(
                text(tag["count"].to_string())
                    .font(tok::type_::LABEL)
                    .color(theme.text_secondary),
            );
        if selected
            && s.scope.is_empty()
            && s.library.filter_count() == 1
            && s.note_id.is_none()
            && !s.note_nav.active()
        {
            item = item.fill(rune::color::hex("#1d1d1d").unwrap());
        }
        group = group.child(item.hover_fill(theme.card).on_press(move |s: &mut State| {
            s.library.clear_filters();
            s.library.pick_filter("tag", &name);
            s.query = TextEdit::new("");
            s.committed_query.clear();
            s.choose(String::new());
        }));
    }
    if tags.len() > 8 {
        let title = if s.library.filters.show_all_tags {
            "Show fewer".into()
        } else {
            format!("Show all {}", tags.len())
        };
        group = group.child(
            row()
                .h(32.)
                .px(8.)
                .items_center()
                .role("button")
                .label(title.clone())
                .child(text(title).font(tok::type_::BODY))
                .on_press(|s: &mut State| {
                    s.library.filters.show_all_tags = !s.library.filters.show_all_tags
                }),
        );
    }
    Some(group)
}
