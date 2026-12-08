mod filters;
mod keyboard;
use super::*;
pub use filters::{filter_button, filters, sidebar_tags, tag_mark};
pub use keyboard::keyboard;
use rune::prefs::Prefs;
use rune::{Align, PopupItem, PopupMenu, SurfaceFit, TextStyle};
use rune_kit::{headless::Slider, Kit};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use time::{OffsetDateTime, UtcOffset, format_description::well_known::Rfc3339};

const GAP: f32 = 8.;
const SIZES: [f32; 4] = [180., 240., 320., 420.];
const COLUMNS: [(&str, &str, f32, f32); 5] = [
    ("author", "Author", 160., 560.),
    ("collections", "Collections", 160., 760.),
    ("tags", "Tags", 200., 900.),
    ("posted", "Posted", 112., 0.),
    ("saved", "Saved", 112., 0.),
];

#[derive(Serialize, Deserialize)]
#[serde(default)]
struct Layout {
    step: usize,
    hidden: HashSet<String>,
    order: Vec<String>,
    widths: HashMap<String, f32>,
    lines: HashMap<String, usize>,
}
impl Default for Layout {
    fn default() -> Self {
        Self {
            step: 1,
            hidden: HashSet::from(["saved".into()]),
            order: ["title", "author", "collections", "tags", "posted", "saved"]
                .map(String::from)
                .into(),
            widths: HashMap::new(),
            lines: HashMap::new(),
        }
    }
}
pub struct Options {
    grid_measures: std::cell::RefCell<Vec<GridMeasure>>,
    filters: filters::Filters,
    prefs: Prefs,
    layout: Layout,
}
impl Default for Options {
    fn default() -> Self {
        let prefs = Prefs::open("Bookmarkio.Rune.Library");
        let layout = prefs.get("layout").unwrap_or_default();
        Self {
            grid_measures: Default::default(),
            filters: Default::default(),
            prefs,
            layout,
        }
    }
}
impl Options {
    pub fn invalidate_grid_from(&mut self, index: usize) {
        self.grid_measures.get_mut().truncate(index);
    }
    fn save(&mut self) {
        let _ = self.prefs.set("layout", &self.layout);
    }
}
fn label(value: impl Into<String>, size: f32, weight: f32, muted: bool) -> El {
    let theme = tok::theme(true);
    text(value)
        .font(TextStyle::new(size, weight))
        .color(if muted {
            theme.text_secondary
        } else {
            theme.text
        })
}
pub(super) fn date(iso: &str) -> String {
    let Ok(parsed) = OffsetDateTime::parse(iso, &Rfc3339) else {
        return iso.get(..10).unwrap_or(iso).into();
    };
    let offset = UtcOffset::current_local_offset().unwrap_or(UtcOffset::UTC);
    let local = parsed.to_offset(offset);
    let month = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ][local.month() as usize - 1];
    let mut result = format!("{month} {}", local.day());
    if local.year() != OffsetDateTime::now_utc().to_offset(offset).year() {
        result.push_str(&format!(", {}", local.year()));
    }
    result
}
fn posted(v: &Value) -> &str {
    v["createdAt"]
        .as_str()
        .unwrap_or_else(|| field(v, "savedAt"))
}
fn classes(v: &Value) -> impl Iterator<Item = &str> {
    field(v, "className").split_whitespace()
}
fn content(v: &Value) -> String {
    let mut t = field(v, "text").to_string();
    for c in v["children"].as_array().into_iter().flatten() {
        t.push_str(&content(c));
    }
    t
}
fn duration(text: &str) -> bool {
    let parts: Vec<_> = text.split(':').collect();
    (2..=3).contains(&parts.len())
        && parts.last().is_some_and(|s| s.len() == 2)
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
}
#[derive(Default)]
struct Summary<'a> {
    image: Option<&'a str>,
    ratio: f32,
    duration: Option<String>,
    avatar: Option<&'a str>,
    metrics: Option<(usize, &'a Value)>,
}
impl<'a> Summary<'a> {
    fn of(b: &'a Value) -> Self {
        fn walk<'a>(out: &mut Summary<'a>, v: &'a Value, parent: &'a Value, depth: usize) {
            if field(v, "kind") == "image"
                && classes(v).any(|s| s == "avatar" || s == "web-icon")
                && out.avatar.is_none()
            {
                out.avatar = v["src"].as_str();
            }
            if out.image.is_none() {
                let src = if field(v, "kind") == "image" && classes(v).next().is_none() {
                    v["src"].as_str()
                } else {
                    v["poster"].as_str()
                };
                if let Some(src) = src {
                    out.image = Some(src);
                    let aspect = v["style"]["aspect"].as_f64().unwrap_or(16. / 9.) as f32;
                    out.ratio = (1. / aspect).clamp(0.5, 4. / 3.);
                    out.duration = parent["children"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .map(content)
                        .find(|s| duration(s.trim()));
                }
            }
            if classes(v).any(|s| s == "metrics") && out.metrics.is_none_or(|(d, _)| d > depth) {
                out.metrics = Some((depth, v));
            }
            for c in v["children"].as_array().into_iter().flatten() {
                walk(out, c, v, depth + 1);
            }
        }
        let mut data = Self {
            ratio: 9. / 16.,
            ..Default::default()
        };
        walk(&mut data, &b["ui"], &Value::Null, 0);
        data.avatar = data.avatar.or_else(|| b["meta"]["channelAvatar"].as_str());
        data
    }
}

fn picture(s: &State, url: &str, w: f32, h: f32, r: f32) -> El {
    let mut frame = el()
        .size(w, h)
        .radius(r)
        .clip_rounded(r)
        .fill(tok::theme(true).card);
    if let Some(img) = s
        .images
        .as_ref()
        .and_then(|imgs| imgs.get(s.base.as_str(), url, w.max(h), 2.))
    {
        frame = frame.pixels_fit(img.pixels(), SurfaceFit::Fill);
    }
    frame
}
fn title(v: &Value) -> &str {
    [field(v, "title"), field(v, "text"), field(v, "url")]
        .into_iter()
        .map(str::trim)
        .find(|s| !s.is_empty())
        .unwrap_or("")
}
fn openable(s: &State, e: El, v: &Value) -> El {
    let id = field(v, "id").to_owned();
    let e = if s
        .detail
        .as_ref()
        .is_some_and(|selected| field(selected, "id") == id)
    {
        e.fill(tok::theme(true).card)
    } else {
        e
    };
    e.key(&id)
        .focusable(true)
        .role("button")
        .label(title(v).to_owned())
        .cursor(rune::Cursor::Pointer)
        .hover_fill(rune::color::hex("#202020").unwrap())
        .on_press(move |s: &mut State| {
            if s.mode == Mode::Table && s.detail.as_ref().is_some_and(|v| field(v, "id") == id) {
                s.close_detail();
            } else {
                s.open(&id)
            }
        })
}
fn tags(s: &State, v: &Value) -> El {
    let mut line = row().items_center().gap(4.).h(28.).clip_rounded(0.);
    for tag in v["tags"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        let own = tag.to_string();
        let style = s.facets["tags"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|v| field(v, "name") == tag)
            .unwrap_or(&Value::Null);
        let tint = rune::color::hex(filters::tag_color(style)).unwrap();
        let fg = tint.mix(rune::Color::WHITE, 0.5);
        line = line.child(
            row()
                .role("button")
                .focusable(true)
                .label(format!("Filter by tag {tag}"))
                .on_press(move |s: &mut State| filters::apply_tag(s, &own))
                .h(28.)
                .px(10.)
                .radius(14.)
                .items_center()
                .gap(5.)
                .fill(tint.alpha(0.14))
                .border(1., tint.alpha(0.36))
                .children(
                    style["icon"]
                        .is_string()
                        .then(|| filters::tag_mark(s, style)),
                )
                .child(label(tag, 13., 500., false).color(fg)),
        );
    }
    line
}

fn tile(s: &State, v: &Value, card: &Summary<'_>, width: f32) -> El {
    let id = field(v, "id");
    let inside = width - 16.;
    let mut tile = col().w(width).padding(8.).gap(8.).radius(12.);
    if let Some(src) = card.image {
        let mut img = picture(s, src, inside, inside * card.ratio, 8.);
        if let Some(duration) = &card.duration {
            img = img.child(
                row()
                    .pin(None, None, Some(6.), Some(6.))
                    .items_center()
                    .gap(4.)
                    .radius(5.)
                    .px(5.)
                    .h(19.)
                    .fill(rune::Color::BLACK.alpha(0.7))
                    .child(label(format!("▶ {duration}"), 12., 500., false)),
            );
        }
        tile = tile.child(img);
    }
    let mut by = row().h(20.).items_center().gap(6.);
    if s.scope.is_empty() {
        by = by.child(icons::scope(s, field(v, "plugin")));
    }
    by = by
        .child(
            label(field(v, "author"), 12., 400., true)
                .grow(1.)
                .min_w(0.)
                .truncate(),
        )
        .child(label(date(posted(v)), 12., 400., true));
    let (font, weight, height, lines) = if card.image.is_some() {
        (14., 500., 20., 2)
    } else {
        (15., 400., 24., 8)
    };
    let mut info = col().gap(4.).child(by).child(
        text(title(v))
            .font(TextStyle::new(font, weight).lh(height))
            .color(tok::theme(true).text)
            .wrap()
            .max_lines(lines),
    );
    if let (Some((_, metrics)), Some(images)) = (card.metrics, &s.images)
        && let Ok(mut node) = serde_json::from_value::<cards::CardNode>(metrics.clone())
    {
        node.children.retain(|n| n.role != "time");
        let context = cards::CardContext {
            base_url: s.base.as_str(),
            images,
            scale: 2.,
            width: inside,
            expanded: &s.expanded,
            key: id,
        };
        let line = cards::render(&node, &context, |_: &mut State, _| {});
        info = info.child(el().w(inside).h(20.).clip_rounded(0.).child(line));
    }
    tile = tile.child(info);
    if v["tags"].as_array().is_some_and(|a| !a.is_empty()) {
        tile = tile.child(tags(s, v));
    }
    openable(s, tile, v).test_id("bookmark-tile")
}
pub fn empty(s: &State, width: f32) -> El {
    let accounts = s.events.accounts();
    let filtered = !s.scope.is_empty() || s.library.filter_count() > 0;
    let query = &s.committed_query;
    let syncing = accounts.iter().find(|a| field(a, "status") == "syncing");
    let (icon, description, action) = if let Some(a) = syncing.filter(|_| query.is_empty()) {
        let id = field(a, "plugin");
        let name = s.plugins.as_array().and_then(|plugins| plugins.iter().find(|p| field(p, "id") == id))
            .and_then(|p| p["name"].as_str()).unwrap_or(id);
        (rune_kit::Spinner::new().size(16.).build(&Kit::neutral(true)), format!("Syncing {name}"), None)
    } else if filtered || !query.is_empty() {
        let title = if query.is_empty() { "No posts match".into() } else { format!("No posts match “{query}”") };
        (icons::icon(s, "Search"), title, filtered.then(|| button("Clear filters", false, |s| {
            s.library.clear_filters();
            s.choose(String::new());
        })))
    } else if accounts.is_empty() {
        (icons::icon(s, "Plug"), "Nothing saved yet".into(), Some(button("Connect a platform", true, |s| s.settings.open(&s.base))))
    } else {
        (icons::icon(s, "BookOpen"), "Nothing here yet".into(), None)
    };
    let theme = tok::theme(true);
    let mut notice = col().w(width).pt(if s.mode == Mode::Grid { 64. } else { 48. }).pb(48.).gap(16.).items_center();
    if s.mode == Mode::Table { notice = notice.grow(1.).justify_center(); }
    notice.child(el().size(36., 36.).radius(12.).center().fill(theme.card).child(icon))
        .child(text(description).font(TextStyle::new(14., 400.).lh(20.)).color(theme.text_secondary))
        .children(action)
}

pub(super) fn grid_columns(s: &State, width: f32) -> usize {
    let size = SIZES[s.library.layout.step.min(SIZES.len() - 1)];
    (((width - GAP) / (size + GAP)).floor() as usize).max(1)
}
struct GridMeasure {
    image_ratio: Option<f32>,
    title_chars: usize,
    has_metrics: bool,
}
impl GridMeasure {
    fn of(post: &Value) -> Self {
        let card = Summary::of(post);
        Self {
            image_ratio: card.image.map(|_| card.ratio),
            title_chars: if card.image.is_none() { title(post).chars().count() } else { 0 },
            has_metrics: card.metrics.is_some(),
        }
    }
}
pub fn grid(s: &State, width: f32) -> El {
    let count = grid_columns(s, width);
    let w = (width - GAP) / count as f32 - GAP;
    let mut lanes = vec![(0.0_f32, Vec::<(usize, f32)>::new()); count];
    let mut measures = s.library.grid_measures.borrow_mut();
    let measured = measures.len();
    measures.extend(s.items[measured..].iter().map(GridMeasure::of));
    for (index, (v, measure)) in s.items.iter().zip(measures.iter()).enumerate() {
        let body = if let Some(ratio) = measure.image_ratio {
            (w - 16.) * ratio + 48.
        } else {
            (measure.title_chars as f32 * 7.5 / (w - 16.))
                .ceil()
                .clamp(1., 8.)
                * 24.
        };
        let height = body
            + 40.
            + if measure.has_metrics { 24. } else { 0. }
            + if v["tags"].as_array().is_some_and(|a| !a.is_empty()) {
                36.
            } else {
                0.
            };
        let (total, items) = lanes.iter_mut().min_by(|a, b| a.0.total_cmp(&b.0)).unwrap();
        items.push((index, height));
        *total += height + GAP;
    }
    row()
        .w(width)
        .padding(GAP)
        .gap(GAP)
        .items_start()
        .children(lanes.into_iter().enumerate().map(|(n, (_, items))| {
            let indices = std::rc::Rc::new(items);
            let keys = indices.clone();
            let estimates = indices.clone();
            col()
                .w(w)
                .key(format!("grid-lane-{n}"))
                .gap(GAP)
                .growth(rune::GrowthSpec::default())
                .virtual_rows(
                    indices.len(),
                    180.,
                    move |s: &State, i| field(&s.items[keys[i].0], "id").into(),
                    move |s: &State, i| {
                        let value = &s.items[indices[i].0];
                        tile(s, value, &Summary::of(value), w)
                    },
                )
                .virtual_row_estimates(move |_: &State, i| estimates[i].1)
                .virtual_overscan(1., 0.5)
        }))
}

pub fn view_options(s: &State) -> El {
    let step = s.library.layout.step.min(SIZES.len() - 1) as f32;
    let center = 10. + step * 20.;
    let track = el().size(78., 18.).radius(9.).clip_rounded(9.)
        .border(1., tok::theme(true).card_border)
        .child(el().w(center - 2.).h_full().fill(rune::color::hex("#1a1a1a").unwrap()));
    let control = el().size(80., 32.).center()
        .child(track)
        .child(el().pin(Some(center - 8.), Some(8.), None, None)
            .size(16., 16.).radius(8.).fill(rune::Color::WHITE))
        .radius(9.).focus_ring(1., 1., tok::theme(true).text_secondary);
    Slider::new("tile-size", step)
        .label("Tile size")
        .content(control)
        .knob_size(20.)
        .range(0. ..=3.)
        .step(1.)
        .keyboard_step(1.)
        .on_change(|s: &mut State, n, done| {
            s.library.layout.step = n.round() as usize;
            if done {
                s.library.save();
            }
        })
        .build()
        .help("Tile size")
}

fn columns(s: &State, width: f32) -> Vec<(&'static str, &'static str, f32)> {
    let mut fields = Vec::new();
    if s.scope.is_empty() {
        fields.push(("platform", "", 40.));
    }
    let layout = &s.library.layout;
    let mut visible = COLUMNS
        .iter()
        .filter(|(id, _, _, below)| width >= *below && !layout.hidden.contains(*id))
        .map(|&(key, name, default, _)| {
            (
                key,
                name,
                layout.widths.get(key).copied().unwrap_or(default),
            )
        })
        .collect::<Vec<_>>();
    let available = (width - if fields.is_empty() { 0. } else { 40. } - 72.).max(64.);
    let fixed: f32 = visible.iter().map(|c| c.2).sum();
    if fixed > available - 64. {
        let scale = ((available - 64.) / fixed).clamp(0., 1.);
        for c in &mut visible {
            c.2 *= scale;
        }
    }
    fields.push((
        "title",
        "Title",
        (available - visible.iter().map(|c| c.2).sum::<f32>()).max(64.),
    ));
    fields.extend(visible);
    fields.sort_by_key(|(key, _, _)| {
        if *key == "platform" {
            0
        } else {
            1 + layout
                .order
                .iter()
                .position(|k| k == key)
                .unwrap_or(layout.order.len())
        }
    });
    fields
}
pub fn table_header(s: &State, width: f32) -> El {
    let mut header = row()
        .w(width)
        .h(37.)
        .items_center()
        .border_sides([0., 0., 1., 0.], rune::color::hex("#1a1a1a").unwrap());
    for (key, name, w) in columns(s, width) {
        let active = s.sort == key || s.sort.is_empty() && key == "posted";
        let sortable = matches!(key, "title" | "author" | "posted" | "saved");
        let mut cell = row().w(w).h_full().items_center().px(12.).gap(4.);
        if matches!(key, "posted" | "saved") {
            cell = cell.child(el().grow(1.));
        }
        cell = cell.child(label(name, 13., 500., true));
        if active && sortable {
            cell = cell.child(label(if s.desc { "↓" } else { "↑" }, 11., 400., true));
        }
        if sortable {
            cell = cell
                .role("button")
                .focusable(true)
                .label(format!("Sort by {name}"))
                .cursor(rune::Cursor::Pointer)
                .on_press(move |s: &mut State| {
                    s.desc = if active {
                        !s.desc
                    } else {
                        matches!(key, "posted" | "saved")
                    };
                    s.sort = key;
                    s.load(0);
                });
        }
        if key != "platform" {
            let anchor = format!("column-{key}");
            cell = cell
                .key(anchor.clone())
                .on_secondary_press(move |s: &mut State, _, tx| {
                    let layout = &s.library.layout;
                    let position = layout.order.iter().position(|k| k == key).unwrap_or(0);
                    let mut menu = PopupMenu::new()
                        .item(PopupItem::new("left", "Move left").enabled(position > 0))
                        .item(
                            PopupItem::new("right", "Move right")
                                .enabled(position + 1 < layout.order.len()),
                        );
                    if matches!(key, "title" | "author" | "collections") {
                        let lines = layout.lines.get(key).copied().unwrap_or(1);
                        menu = menu.submenu(
                            "Text wrapping",
                            PopupMenu::new().items(
                                [(1, "One line"), (2, "Two lines"), (0, "Wrap")].map(|(n, t)| {
                                    PopupItem::new(format!("lines-{n}"), t).checked(n == lines)
                                }),
                            ),
                        );
                    }
                    if key != "title" {
                        menu = menu
                            .item(PopupItem::new("width", "Reset width"))
                            .item(PopupItem::new("hide", "Hide column"));
                    }
                    tx.popup_menu(menu, anchor.clone(), move |s: &mut State, id, _| {
                        let layout = &mut s.library.layout;
                        match id {
                            Some("left" | "right") => {
                                let i = layout.order.iter().position(|k| k == key).unwrap_or(0);
                                let to = if id == Some("left") {
                                    i.saturating_sub(1)
                                } else {
                                    (i + 1).min(layout.order.len() - 1)
                                };
                                layout.order.swap(i, to);
                            }
                            Some("hide") => {
                                layout.hidden.insert(key.into());
                            }
                            Some("width") => {
                                layout.widths.remove(key);
                            }
                            Some(value) if value.starts_with("lines-") => {
                                if let Ok(n) = value[6..].parse() {
                                    layout.lines.insert(key.into(), n);
                                }
                            }
                            _ => return,
                        }
                        s.library.save();
                    });
                });
        }
        if key != "platform" && key != "title" {
            cell = cell.child(
                el().key(format!("resize-{key}"))
                    .pin(None, Some(0.), Some(0.), Some(0.))
                    .w(7.)
                    .cursor(rune::Cursor::ResizeColumn)
                    .on_drag(move |s: &mut State, d: &mut rune::Drag, _| {
                        if d.phase == rune::Phase::Down {
                            d.data = w;
                        }
                        let n = if d.cancelled() {
                            d.data
                        } else {
                            (d.data + d.dx).clamp(48., width * 0.65)
                        };
                        s.library.layout.widths.insert(key.into(), n);
                        if d.phase == rune::Phase::Up {
                            s.library.save();
                        }
                    })
                    .on_double_press_tx(move |s: &mut State, tx| {
                        tx.instant();
                        s.library.layout.widths.remove(key);
                        s.library.save();
                    }),
            );
        }
        header = header.child(cell);
    }
    header
        .child(el().grow(1.))
        .child(
            el().key("table-columns")
                .role("button")
                .label("Columns")
                .focusable(true)
                .size(28., 28.)
                .center()
                .child(icons::icon(s, "SlidersHorizontal"))
                .on_press_tx(|s: &mut State, tx| {
                    let menu = PopupMenu::new().items(COLUMNS.iter().map(|(key, name, _, _)| {
                        PopupItem::new(*key, *name).checked(!s.library.layout.hidden.contains(*key))
                    }));
                    tx.popup_menu(menu, "table-columns", |s: &mut State, id, _| {
                        if let Some(id) = id {
                            if !s.library.layout.hidden.remove(id) {
                                s.library.layout.hidden.insert(id.into());
                            }
                            s.library.save();
                        }
                    });
                }),
        )
        .child(el().w(12.))
}
fn table_text(s: &State, key: &str, value: &str, muted: bool) -> El {
    let n = s.library.layout.lines.get(key).copied().unwrap_or(1);
    let t = label(value, 13., 400., muted).min_w(0.).grow(1.);
    match n {
        1 => t.truncate(),
        0 => t.wrap(),
        _ => t.wrap().max_lines(n),
    }
}

pub fn table_row(s: &State, v: &Value, width: f32) -> El {
    let summary = Summary::of(v);
    let mut line = row()
        .w(width)
        .min_h(37.)
        .py(6.)
        .items_center()
        .border_sides([0., 0., 1., 0.], rune::color::hex("#1a1a1a").unwrap());
    for (key, _, w) in columns(s, width) {
        let mut cell = row()
            .w(w)
            .clip_rounded(0.)
            .px(12.)
            .items_center()
            .gap(if key == "title" { 10. } else { 8. });
        cell = match key {
            "platform" => cell.child(icons::scope(s, field(v, "plugin"))),
            "title" => {
                if let Some(src) = summary.image {
                    cell = cell.child(picture(s, src, 32., 20., 3.));
                }
                cell.child(table_text(
                    s,
                    key,
                    if s.library.layout.lines.get(key).copied().unwrap_or(1) == 1 {
                        title(v).lines().next().unwrap_or("")
                    } else {
                        title(v)
                    },
                    false,
                ))
            }
            "author" => {
                if let Some(src) = summary.avatar {
                    cell = cell.child(picture(s, src, 16., 16., 8.));
                }
                cell.child(table_text(s, key, field(v, "author"), false))
            }
            "collections" => cell.child(table_text(
                s,
                key,
                &v["collections"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join(", "),
                false,
            )),
            "tags" => cell.child(tags(s, v).w((w - 24.).max(0.))),
            _ => cell.child(
                label(
                    date(if key == "posted" {
                        posted(v)
                    } else {
                        field(v, "savedAt")
                    }),
                    13.,
                    400.,
                    false,
                )
                .w_full()
                .align(Align::End),
            ),
        };
        line = line.child(cell);
    }
    openable(s, line, v)
}
