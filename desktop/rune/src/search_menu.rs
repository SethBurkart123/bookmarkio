use super::*;
use rune::{Align, Key, KeyEvent, Side, Tx};

#[derive(Clone)]
enum Pick {
    Scope(String),
    Page(String),
    Post(String),
    Add,
    Settings,
}

struct Entry {
    group: &'static str,
    label: String,
    icon: &'static str,
    action: Pick,
}

fn entries(s: &State) -> Vec<Entry> {
    let q = s.query.text.trim().to_lowercase();
    let mut entries = Vec::new();
    let mut add = |group, label: &str, icon, action| {
        entries.push(Entry {
            group,
            label: label.into(),
            icon,
            action,
        })
    };
    if !q.is_empty() {
        let platforms = s.facets["plugins"].as_array().into_iter().flatten();
        for p in platforms
            .filter(|v| field(v, "name").to_lowercase().contains(&q))
            .take(6)
        {
            add(
                "Filters",
                field(p, "name"),
                "ListFilter",
                Pick::Scope(field(p, "id").into()),
            );
        }
        let pages = s.pages.as_array().into_iter().flatten();
        for p in pages
            .filter(|v| field(v, "title").to_lowercase().contains(&q))
            .take(5)
        {
            add(
                "Pages",
                field(p, "title"),
                "FileText",
                Pick::Page(field(p, "id").into()),
            );
        }
        if !s.busy && s.search_at.is_none() {
            for p in s.items.iter().take(5) {
                let title = [field(p, "title"), field(p, "text"), field(p, "url")]
                    .into_iter()
                    .find(|v| !v.is_empty())
                    .unwrap_or("");
                add(
                    "Posts",
                    title.lines().next().unwrap_or(""),
                    "Bookmark",
                    Pick::Post(field(p, "id").into()),
                );
            }
        }
    }
    for (title, icon, pick) in [
        ("Add a link", "Plus", Pick::Add),
        ("Settings", "Settings", Pick::Settings),
    ] {
        if title.to_lowercase().contains(&q) {
            add("Commands", title, icon, pick);
        }
    }
    entries
}
fn choose(s: &mut State, pick: &Pick, tx: &mut Tx) {
    s.search_open = false;
    s.search_at = None;
    tx.blur();
    match pick {
        Pick::Scope(id) => {
            s.query = TextEdit::new("");
            s.choose(id.clone());
        }
        Pick::Post(id) => s.open(id),
        Pick::Page(id) => notes::navigation::open(s, id),
        Pick::Settings => s.settings.open(&s.base),
        Pick::Add => {
            add::open(s, &[]);
            tx.focus("add-url", true);
        }
    }
}
pub fn keyboard(s: &mut State, e: &KeyEvent, tx: &mut Tx) -> bool {
    if !s.search_open {
        return false;
    }
    match e.key {
        Key::Tab => {
            s.search_open = false;
            return false;
        }
        Key::Escape => {
            s.search_open = false;
            tx.blur();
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
    let mut group = "";
    for (i, e) in entries.into_iter().enumerate() {
        if group != e.group {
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
            .h(30.)
            .items_center()
            .px(8.)
            .gap(8.)
            .radius(6.)
            .child(icons::icon(s, e.icon))
            .child(text(e.label).grow(1.).shrink().single_line().color(t.text));
        if s.search_index == Some(i) {
            item = item.fill(t.control_off);
        }
        panel = panel.child(
            item.hover_fill(t.control_off)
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
