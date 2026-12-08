use super::*;

#[derive(Default)]
pub(super) struct Filters {
    values: Vec<(String, String)>,
    edit: Option<Editor>,
}

struct Editor {
    key: String,
    input: TextEdit,
    end: TextEdit,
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
        end: TextEdit::new(b),
        error: false,
    });
    tx.focus("filter-value", true);
}

fn commit(s: &mut State) {
    let Some(editor) = s.library.filters.edit.as_mut() else {
        return;
    };
    let a = editor.input.text.trim();
    let b = editor.end.text.trim();
    let key = editor.key.clone();
    let value = if dates(&key) {
        let valid = |day: &str| {
            day.is_empty() || OffsetDateTime::parse(&format!("{day}T00:00:00Z"), &Rfc3339).is_ok()
        };
        if !valid(a) || !valid(b) || !a.is_empty() && !b.is_empty() && a > b {
            editor.error = true;
            return;
        }
        if a.is_empty() && b.is_empty() {
            String::new()
        } else {
            format!("{a}..{b}")
        }
    } else {
        a.to_string()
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

pub fn filters(s: &State) -> Option<El> {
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
        bar = bar.child(label(name(&e.key), 13., 500., false)).child(
            text_input(&e.input, tok::type_::BODY)
                .key("filter-value")
                .label(if date { "From date" } else { "Author" })
                .w(if date { 120. } else { 190. })
                .px(7.)
                .h(28.)
                .radius(5.)
                .fill(theme.card)
                .color(theme.text)
                .placeholder(
                    if date { "YYYY-MM-DD" } else { "Author" },
                    theme.text_secondary,
                )
                .on_edit(|s: &mut State| &mut s.library.filters.edit.as_mut().unwrap().input)
                .on_submit(|s: &mut State, _| commit(s)),
        );
        if date {
            bar = bar.child(label("to", 12., 400., true)).child(
                text_input(&e.end, tok::type_::BODY)
                    .key("filter-end")
                    .label("To date")
                    .w(120.)
                    .h(28.)
                    .px(7.)
                    .radius(5.)
                    .fill(theme.card)
                    .color(theme.text)
                    .placeholder("YYYY-MM-DD", theme.text_secondary)
                    .on_edit(|s: &mut State| &mut s.library.filters.edit.as_mut().unwrap().end)
                    .on_submit(|s: &mut State, _| commit(s)),
            );
        }
        bar = bar
            .child(button("Apply", false, commit))
            .child(button("Cancel", false, |s| s.library.filters.edit = None));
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
