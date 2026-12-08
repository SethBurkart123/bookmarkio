use super::*;
use rune::{Key, KeyEvent, Side, Tx};

const FIELDS: [(&str, &str); 6] = [
    ("scope", "Platform"),
    ("tag", "Tags"),
    ("author", "Author"),
    ("posted", "Posted"),
    ("saved", "Saved"),
    ("media", "Media"),
];

pub(super) struct Menu {
    pub key: String,
    pub anchor: String,
    query: TextEdit,
    index: Option<usize>,
}

fn start(s: &mut State, key: &str, anchor: &str, tx: &mut Tx) {
    s.library.filters.menu = Some(Menu {
        key: key.into(),
        anchor: anchor.into(),
        query: TextEdit::new(""),
        index: None,
    });
    tx.focus_when_shown("filter-search", false);
}

fn options(s: &State, menu: &Menu) -> Vec<(String, String)> {
    let mut list = Vec::new();
    match menu.key.as_str() {
        "" => {
            for (key, name) in FIELDS {
                if !s
                    .library
                    .filters
                    .values
                    .iter()
                    .any(|(k, _)| underlying(k) == key)
                    && !(key == "scope" && !s.scope.is_empty())
                {
                    list.push((key.into(), name.into()));
                }
            }
        }
        "scope" | "notScope" => {
            for plugin in s.facets["plugins"].as_array().into_iter().flatten() {
                let id = field(plugin, "id");
                let platform = field(plugin, "name");
                list.push((id.into(), platform.into()));
                for c in plugin["collections"].as_array().into_iter().flatten() {
                    let title = field(c, "name");
                    list.push((format!("{id}/{title}"), format!("{platform} › {title}")));
                }
            }
        }
        "media" => list.extend([
            ("image".into(), "Image".into()),
            ("video".into(), "Video".into()),
        ]),
        _ => {
            for t in s.facets["tags"].as_array().into_iter().flatten() {
                let name = field(t, "name");
                list.push((name.into(), name.into()));
            }
        }
    }
    let q = menu.query.text.trim().to_lowercase();
    list.retain(|(_, label)| label.to_lowercase().contains(&q));
    list
}

pub(super) fn underlying(key: &str) -> &str {
    match key {
        "notTag" => "tag",
        "notScope" | "sidebar" => "scope",
        "authorHas" => "author",
        _ => key,
    }
}

fn choose(s: &mut State, id: &str, tx: &mut Tx) {
    let Some(menu) = s.library.filters.menu.take() else {
        return;
    };
    if menu.key.is_empty() {
        if filters::single(id) {
            filters::edit(s, if id == "author" { "authorHas" } else { id }, tx);
        } else {
            start(s, id, "filter-active-value", tx);
        }
    } else {
        s.library.filters.toggle(&menu.key, id);
        s.library.filters.menu = Some(Menu {
            anchor: "filter-active-value".into(),
            ..menu
        });
        s.load(0);
        tx.focus_when_shown("filter-search", false);
    }
}

fn keyboard(s: &mut State, e: &KeyEvent, tx: &mut Tx) -> bool {
    let Some(menu) = &s.library.filters.menu else {
        return false;
    };
    match e.key {
        Key::Escape | Key::Tab => {
            let anchor = menu.anchor.clone();
            s.library.filters.menu = None;
            tx.focus_when_shown(
                if anchor == "filter-active-value" {
                    "library-filter"
                } else {
                    &anchor
                },
                false,
            );
            e.key == Key::Escape
        }
        Key::Down | Key::Up => {
            let n = options(s, menu).len();
            if n == 0 {
                return true;
            }
            let i = match (menu.index, &e.key) {
                (Some(i), Key::Down) => (i + 1) % n,
                (Some(i), _) => (i + n - 1) % n,
                (None, Key::Down) => 0,
                _ => n - 1,
            };
            s.library.filters.menu.as_mut().unwrap().index = Some(i);
            tx.scroll_into_view_in("filter-options", &format!("filter-option-{i}"));
            true
        }
        Key::Enter => {
            if let Some((id, _)) = options(s, menu).get(menu.index.unwrap_or(0)) {
                choose(s, id, tx);
            }
            true
        }
        _ => false,
    }
}

pub(super) fn trigger(s: &State, add: bool) -> El {
    let key = if add {
        "library-add-filter"
    } else {
        "library-filter"
    };
    let selected = !s.scope.is_empty()
        || s.library.filter_count() > 0
        || pending(s).is_some()
        || s.library.filters.edit.is_some();
    let label = if add {
        "Add filter"
    } else if selected {
        "Filters"
    } else {
        "Filter"
    };
    el().key(key)
        .role("button")
        .label(label)
        .focusable(true)
        .size(30., 30.)
        .center()
        .radius(6.)
        .child(icons::icon(s, if add { "Plus" } else { "ListFilter" }))
        .on_press_tx(move |s: &mut State, tx| {
            if !add && selected {
                s.library.filters.hidden = !s.library.filters.hidden;
                s.library.filters.menu = None;
            } else {
                start(s, "", key, tx);
            }
        })
}

pub(super) fn pending(s: &State) -> Option<El> {
    let menu = s.library.filters.menu.as_ref()?;
    if menu.anchor != "filter-active-value" {
        return None;
    }
    let title = FIELDS.iter().find(|(k, _)| *k == underlying(&menu.key))?.1;
    let key = menu.key.to_owned();
    let op = if key.starts_with("not") {
        "is not"
    } else {
        "is"
    };
    let mut chip = row()
        .h(26.)
        .items_center()
        .px(6.)
        .gap(4.)
        .radius(6.)
        .border(1., tok::theme(true).card_border)
        .child(label(title, 12., 500., false));
    chip = chip.child(
        label(op, 12., 400., false)
            .role("button")
            .label("Change operator")
            .on_press(move |s: &mut State| {
                if let Some(menu) = &mut s.library.filters.menu {
                    menu.key = match key.as_str() {
                        "scope" => "notScope",
                        "notScope" => "scope",
                        "tag" => "notTag",
                        "notTag" => "tag",
                        _ => &key,
                    }
                    .into();
                }
            }),
    );
    let picked = s
        .library
        .filters
        .values
        .iter()
        .filter(|(k, _)| *k == menu.key)
        .map(|(_, v)| v.as_str())
        .collect::<Vec<_>>()
        .join(", ");
    Some(
        chip.child(
            label(
                if picked.is_empty() { "any" } else { &picked },
                12.,
                400.,
                true,
            )
            .key("filter-active-value"),
        ),
    )
}

pub(super) fn reopen(s: &mut State, key: &str, anchor: &str, tx: &mut Tx) {
    start(s, key, anchor, tx);
}

pub(super) fn panel(s: &State) -> Option<El> {
    let menu = s.library.filters.menu.as_ref()?;
    let t = tok::theme(true);
    let mut list = col().key("filter-options").max_h(280.).scroll(ScrollSpec {
        stick_bottom: false,
    });
    let choices = options(s, menu);
    for (i, (id, title)) in choices.iter().enumerate() {
        let id = id.clone();
        let mut item = row()
            .key(format!("filter-option-{i}"))
            .h(32.)
            .px(8.)
            .items_center()
            .radius(6.)
            .gap(8.)
            .role(if menu.key.is_empty() {
                "menuitem"
            } else {
                "menuitemcheckbox"
            })
            .label(title.clone())
            .child(label(title, 13., 400., false).grow(1.).truncate());
        if menu.index == Some(i) {
            item = item.fill(t.control_off);
        }
        if s.library.has_filter(&menu.key, &id) {
            item = item.checked(true).child(icons::icon(s, "Check"));
        }
        list = list.child(
            item.hover_fill(t.control_off)
                .on_press_tx(move |s: &mut State, tx| choose(s, &id, tx)),
        );
    }
    if choices.is_empty() {
        list = list.child(label("No matches", 13., 400., true).padding(8.));
    }
    Some(
        col()
            .key("filter-popup")
            .w(if menu.key.is_empty() { 224. } else { 192. })
            .padding(4.)
            .gap(if menu.key.is_empty() { 4. } else { 0. })
            .radius(12.)
            .fill(t.card)
            .border(1., t.card_border)
            .role("menu")
            .child(
                text_input(&menu.query, tok::type_::BODY)
                    .key("filter-search")
                    .label("Filter options")
                    .w_full()
                    .h(if menu.key.is_empty() || !menu.query.text.is_empty() {
                        30.
                    } else {
                        0.
                    })
                    .clip_rounded(0.)
                    .px(8.)
                    .color(t.text)
                    .placeholder(
                        if menu.key.is_empty() {
                            "Filter by…"
                        } else {
                            "Search…"
                        },
                        t.text_secondary,
                    )
                    .on_edit(|s: &mut State| &mut s.library.filters.menu.as_mut().unwrap().query)
                    .on_input_change(|s: &mut State, _| {
                        s.library.filters.menu.as_mut().unwrap().index = None
                    })
                    .on_key_preview(keyboard),
            )
            .child(list)
            .on_any_press(|s: &mut State, _, p, _| {
                if p.x < 0. || p.x > p.w || p.y < -34. || p.y > p.h {
                    s.library.filters.menu = None;
                }
            })
            .anchored(
                menu.anchor.clone(),
                Side::Bottom,
                if menu.anchor == "library-filter" {
                    Align::End
                } else {
                    Align::Start
                },
                5.,
            ),
    )
}
