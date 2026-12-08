use super::*;
use rune::{Key, KeyEvent, Tx};

fn select(s: &mut State, id: String, tx: &mut Tx) {
    tx.scroll_into_view_in("bookmarks", &id);
    tx.focus_when_shown(&id, true);
    s.open(&id);
}

/// Navigate the masonry by its measured tile centres. j/k always follow the saved order.
pub fn keyboard(s: &mut State, e: &KeyEvent, tx: &mut Tx) -> bool {
    if e.key == Key::Escape && s.library.filters.dismiss() {
        return true;
    }
    if tx.text_focused()
        || e.mods.cmd
        || e.mods.alt
        || e.mods.ctrl
        || s.note_id.is_some()
        || s.settings.visible
        || (s.media.is_some() && !tx.focus_within("bookmarks"))
        || s.add.is_some()
        || s.mode == Mode::Feed
        || s.items.is_empty()
    {
        return false;
    }
    let focused = tx
        .focused()
        .and_then(|key| s.items.iter().position(|v| field(v, "id") == key));
    let at = focused.or_else(|| {
        s.detail
            .as_ref()
            .and_then(|detail| s.items.iter().position(|v| v["id"] == detail["id"]))
    });
    if tx.focused().is_some() && focused.is_none() && s.post_route.is_none() {
        return false;
    }
    let direction = match &e.key {
        Key::Text(k) if k == "o" => {
            let Some(i) = at else { return false };
            if let Ok(url) = s.base.join(field(&s.items[i], "url")) {
                let _ = tx.open_url(url.as_str());
            }
            return true;
        }
        Key::Text(k) if k == "j" => (0, 1, false),
        Key::Text(k) if k == "k" => (0, -1, false),
        Key::Down => (0, 1, true),
        Key::Up => (0, -1, true),
        Key::Right if s.mode == Mode::Grid => (1, 0, true),
        Key::Left if s.mode == Mode::Grid => (-1, 0, true),
        _ => return false,
    };
    let (dx, dy, arrow) = direction;
    if arrow && tx.focused().is_some() && !tx.focus_within("bookmarks") {
        return false;
    }
    if !arrow || s.mode == Mode::Table || at.is_none() {
        let next = at.map_or(0, |i| {
            i.saturating_add_signed(dy as isize).min(s.items.len() - 1)
        });
        select(s, field(&s.items[next], "id").into(), tx);
        return true;
    }
    let from = field(&s.items[at.unwrap()], "id").to_owned();
    tx.read_elements(move |s: &mut State, nodes, tx| {
        let tiles = || {
            nodes
                .iter()
                .filter(|n| n.test_id.as_deref() == Some("bookmark-tile"))
        };
        let Some(origin) = tiles().find(|n| n.key.as_deref() == Some(&from)) else {
            return;
        };
        let [x, y, w, h] = origin.rect;
        let best = tiles()
            .filter_map(|v| {
                let [vx, vy, vw, vh] = v.rect;
                let horizontal = vx + vw / 2. - (x + w / 2.);
                let vertical = vy + vh / 2. - (y + h / 2.);
                let valid = if dx == 0 {
                    horizontal.abs() < 1. && vertical * dy as f32 > 1.
                } else {
                    horizontal * dx as f32 > 1. && horizontal.abs() < 1.5 * (w + GAP)
                };
                valid.then_some((vertical.abs(), v))
            })
            .min_by(|a, b| a.0.total_cmp(&b.0))
            .and_then(|(_, n)| n.key.clone());
        if let Some(id) = best {
            select(s, id, tx);
        }
    });
    true
}
