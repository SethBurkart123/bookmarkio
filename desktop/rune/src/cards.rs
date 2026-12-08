#[path = "cards/images.rs"]
mod images;
#[path = "cards/media.rs"]
mod media;
pub use images::Images;
pub use media::Media;

use rune::{Color, Cursor, El, Link, Span, SurfaceFit, TextStyle, col, el, row, text};
use serde::Deserialize;
use std::collections::HashSet;

#[derive(Clone, Debug, Deserialize)]
pub struct Action {
    pub kind: String,
    pub url: Option<String>,
    pub index: Option<usize>,
    #[serde(skip)]
    pub trigger: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct CardNode {
    pub kind: String,
    pub children: Vec<CardNode>,
    pub text: String,
    pub src: Option<String>,
    pub poster: Option<String>,
    pub svg: Option<String>,
    pub alt: String,
    pub role: String,
    pub action: Option<Action>,
    pub style: Style,
}

impl CardNode {
    pub fn visible(
        value: &serde_json::Value,
        key: &str,
        expanded: &HashSet<String>,
    ) -> Result<Self, serde_json::Error> {
        let (Some(fields), Some(children)) = (value.as_object(), value["children"].as_array()) else {
            return Self::deserialize(value);
        };
        // A closed transcript can contain thousands of cues. Decode its children on expansion.
        let fields = fields.iter()
            .filter(|(name, _)| name.as_str() != "children")
            .map(|(name, value)| (name.as_str(), value));
        let mut node = Self::deserialize(serde::de::value::MapDeserializer::new(fields))?;
        if node.kind != "disclosure" || expanded.contains(key) {
            node.children = children.iter().enumerate()
                .map(|(i, child)| Self::visible(child, &format!("{key}/{i}"), expanded))
                .collect::<Result<_, _>>()?;
        }
        Ok(node)
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Style {
    gap: Option<f32>,
    margin_top: Option<f32>,
    margin_x: Option<f32>,
    margin_bottom: Option<f32>,
    padding: Option<f32>,
    padding_x: Option<f32>,
    push_end: bool,
    width: Option<f32>,
    height: Option<f32>,
    max_width: Option<f32>,
    full_width: bool,
    scroll_x: bool,
    monospace: bool,
    translate_y: Option<f32>,
    max_height: Option<f32>,
    italic: bool,
    radius: Option<f32>,
    border: bool,
    grow: bool,
    wrap: bool,
    anchor: String,
    align: String,
    justify: String,
    background: String,
    tone: String,
    font_size: Option<f32>,
    line_height: Option<f32>,
    weight: Option<f32>,
    aspect: Option<f32>,
    fit: String,
    lines: Option<usize>,
}

pub struct CardContext<'a> {
    pub base_url: &'a str,
    pub images: &'a Images,
    pub width: f32,
    pub expanded: &'a HashSet<String>,
    pub key: &'a str,
}

fn color(hex: &str) -> Color {
    rune::color::hex(hex).unwrap()
}
fn tone(name: &str) -> Color {
    color(match name {
        "muted" => "#a3a3a3",
        "accent" => "#51a2ff",
        "positive" => "#00bf7d",
        "negative" => "#f53e63",
        _ => "#f5f5f5",
    })
}

impl Style {
    fn apply(&self, mut view: El) -> El {
        if let Some(n) = self.margin_x {
            view = view.mx(n);
        }
        if let Some(n) = self.margin_bottom {
            view = view.mb(n);
        }
        if let Some(n) = self.margin_top {
            view = view.mt(n);
        }
        if let Some(n) = self.gap {
            view = view.gap(n);
        }
        if let Some(n) = self.padding {
            view = view.padding(n + u8::from(self.border) as f32);
        }
        if let Some(n) = self.padding_x {
            view = view.px(n);
        }
        if self.full_width {
            view = view.w_full();
        }
        if let Some(y) = self.translate_y {
            view = view.offset(0., y);
        }
        if let Some(n) = self.width {
            view = view.w(n);
        }
        if let Some(n) = self.height {
            view = view.h(n);
        }
        if let Some(n) = self.max_width {
            view = view.max_w(n);
        }
        if let Some(n) = self.max_height {
            view = view.max_h(n);
        }
        if let Some(n) = self.radius {
            view = view.radius(n).clip_rounded(n);
        }
        if let Some(n) = self.aspect {
            view = view.aspect_ratio(n);
        }
        if self.border {
            view = view.border(1., color("#343434"));
        }
        if self.grow {
            view = view.grow(1.).min_w(0.);
        }
        if self.wrap {
            view = view.flex_wrap();
        }
        view = match self.align.as_str() {
            "start" => view.items_start(),
            "center" => view.items_center(),
            "end" => view.items_end(),
            "stretch" => view.items_stretch(),
            _ => view,
        };
        view = match self.justify.as_str() {
            "start" => view.justify_start(),
            "center" => view.justify_center(),
            "end" => view.justify_end(),
            "between" => view.justify_between(),
            _ => view,
        };
        match self.background.as_str() {
            "scrim" => view.fill(Color::BLACK.alpha(0.65)),
            "paper" => view.fill(color("#ffffff")),
            "card" => view.fill(color("#202020")),
            "muted" => view.fill(color("#303030")),
            "accent" => view.fill(color("#2a4264")),
            _ => view,
        }
    }
}

#[derive(Clone, Copy)]
struct Typography<'a> {
    tone: &'a str,
    size: f32,
    line_height: f32,
    weight: f32,
    italic: bool,
    monospace: bool,
}

impl<'a> Typography<'a> {
    fn cascade(self, style: &'a Style) -> Self {
        Self {
            tone: if style.tone.is_empty() || style.tone == "inherit" {
                self.tone
            } else {
                &style.tone
            },
            size: style.font_size.unwrap_or(self.size),
            line_height: style.line_height.unwrap_or(self.line_height),
            weight: style.weight.unwrap_or(self.weight),
            italic: self.italic || style.italic,
            monospace: self.monospace || style.monospace,
        }
    }
}

fn rich_text<S: 'static>(
    node: &CardNode,
    typography: Typography<'_>,
    action: impl Fn(&mut S, Action) + 'static,
) -> El {
    fn append(
        n: &CardNode,
        typography: Typography<'_>,
        content: &mut String,
        spans: &mut Vec<Span>,
        links: &mut Vec<Link>,
    ) {
        let typography = typography.cascade(&n.style);
        let start = content.len();
        content.push_str(if n.kind == "image" { &n.alt } else { &n.text });

        if content.len() > start {
            let mut span = Span::new(start, content.len());
            span.size = Some(typography.size);
            span.weight = Some(typography.weight);
            span.italic = typography.italic;
            span.color = Some(tone(typography.tone));
            if let Some(Action {
                kind,
                url: Some(url),
                ..
            }) = &n.action
            {
                if kind == "link" {
                    if n.style.tone.is_empty() {
                        span.color = Some(tone("accent"));
                    }
                    links.push(Link::new(start..content.len(), url).href(url));
                }
            }
            spans.push(span);
        }
        for child in &n.children {
            append(child, typography, content, spans, links);
        }
        if let Some(Action {
            kind,
            url: Some(url),
            ..
        }) = &n.action
            && kind == "link"
            && !n.children.is_empty()
            && content.len() > start
        {
            links.push(Link::new(start..content.len(), url).href(url));
        }
    }

    let mut content = node.text.clone();
    let mut spans = Vec::new();
    let mut links = Vec::new();
    for child in &node.children {
        append(child, typography, &mut content, &mut spans, &mut links);
    }
    let mut font = TextStyle::new(typography.size, typography.weight)
        .lh(typography.size * typography.line_height);
    font.italic = typography.italic;
    if typography.monospace {
        font = font.mono();
    }
    let mut view = text(content)
        .font(font)
        .color(tone(typography.tone))
        .min_w(0.)
        .shrink()
        .wrap()
        .spans(spans);
    if !links.is_empty() {
        for link in links {
            view = view.link(link);
        }
        view = view.on_link(move |s: &mut S, url, _| {
            action(
                s,
                Action {
                    kind: "link".into(),
                    url: Some(url.into()),
                    index: None,
                    trigger: None,
                },
            )
        });
    }
    if let Some(lines) = node.style.lines {
        view = view.max_lines(lines);
    }
    view
}

pub fn render<S: 'static>(
    node: &CardNode,
    ctx: &CardContext<'_>,
    on_action: impl Fn(&mut S, Action) + Clone + 'static,
) -> El {
    render_media(node, ctx, None, on_action)
}
pub fn render_media<S: 'static>(
    node: &CardNode,
    ctx: &CardContext<'_>,
    active: Option<(&Action, &Media)>,
    on_action: impl Fn(&mut S, Action) + Clone + 'static,
) -> El {
    fn paint<S: 'static, F: Fn(&mut S, Action) + Clone + 'static>(
        node: &CardNode,
        ctx: &CardContext<'_>,
        key: &str,
        typography: Typography<'_>,
        active: Option<(&Action, &Media)>,
        on_action: F,
    ) -> El {
        if let Some((requested, media)) = active {
            let same_url = |raw: Option<&str>| {
                raw == requested.url.as_deref()
                    || raw
                        .and_then(|u| images::http_url(ctx.base_url, u))
                        .as_deref()
                        == requested.url.as_deref()
            };
            let same = node.action.as_ref().is_some_and(|a| {
                a.kind == "play" && a.index == requested.index && same_url(a.url.as_deref())
            });
            let source = matches!(node.kind.as_str(), "video" | "audio")
                && node.src.is_some()
                && (same_url(node.src.as_deref())
                    || node
                        .src
                        .as_deref()
                        .and_then(|raw| images::http_url(ctx.base_url, raw))
                        .as_deref()
                        == media.source_url());
            if same || source {
                return media.inline::<S>(ctx.images, ctx.width, false);
            }
        }
        let style = &node.style;
        let typography = typography.cascade(style);
        let mut action = node.action.clone();
        let kids = || {
            node.children.iter().enumerate().map(|(i, n)| {
                paint(
                    n,
                    ctx,
                    &format!("{key}/{i}"),
                    typography,
                    active,
                    on_action.clone(),
                )
            })
        };
        let mut view = match node.kind.as_str() {
            "row" => {
                let mut line = row();
                for (child, view) in node.children.iter().zip(kids()) {
                    if child.style.push_end {
                        line = line.child(rune::spacer());
                    }
                    line = line.child(view);
                }
                if style.scroll_x {
                    line.scroll_x()
                } else {
                    line
                }
            }
            "overlay" => el().children(kids().enumerate().map(|(i, child)| {
                if i == 0 {
                    child
                } else {
                    match node.children[i].style.anchor.as_str() {
                        "bottom-left" => child.pin(Some(8.), None, None, Some(8.)),
                        "bottom-right" => child.pin(None, None, Some(8.), Some(8.)),
                        "center" => el()
                            .pin(Some(0.), Some(0.), Some(0.), Some(0.))
                            .center()
                            .child(child),
                        _ => child.pin(Some(0.), Some(0.), Some(0.), Some(0.)),
                    }
                }
            })),
            "text" => rich_text(node, typography, on_action.clone()),
            "image" | "svg" | "video" | "audio" => {
                let auto_size =
                    style.width.is_none() && style.height.is_none() && style.aspect.is_none();
                let size = if node.kind == "svg" && auto_size {
                    16.
                } else {
                    style.width.unwrap_or(ctx.width)
                };
                let mut frame = el().label(node.alt.clone());
                if style.width.is_none() && node.kind != "svg" {
                    frame = match (style.height, style.aspect) {
                        (Some(h), Some(aspect)) => frame.w((h * aspect).min(ctx.width)),
                        _ => frame.w_full(),
                    };
                }
                let source = if node.kind == "video" {
                    node.poster.as_ref()
                } else {
                    node.src.as_ref()
                };
                let image = match &node.svg {
                    Some(svg) => Some(ctx.images.svg(
                        &svg.replace("currentColor", &tone(typography.tone).hex()),
                        size,
                    )),
                    None => source.and_then(|s| ctx.images.get(ctx.base_url, s, size)),
                };
                if auto_size {
                    frame = match node.kind.as_str() {
                        "svg" => frame.size(size, size),
                        "audio" => frame.h(44.),
                        _ => {
                            let ratio = image
                                .as_ref()
                                .and_then(|i| i.intrinsic_size())
                                .filter(|[w, h]| *w > 0. && *h > 0.)
                                .map(|[w, h]| w / h)
                                .unwrap_or(16. / 9.);
                            frame.w_full().aspect_ratio(ratio)
                        }
                    };
                }
                if let Some(image) = image {
                    let fit = if style.fit == "contain" || node.kind == "svg" {
                        SurfaceFit::Fit
                    } else {
                        SurfaceFit::Fill
                    };
                    frame = frame.pixels_fit(image.pixels(), fit);
                }
                if matches!(node.kind.as_str(), "video" | "audio") {
                    if node.alt.is_empty() {
                        frame = frame.label(format!("Play {}", node.kind));
                    }
                    frame = frame.center().child(
                        el().size(58., 58.)
                            .center()
                            .radius(29.)
                            .fill(Color::WHITE)
                            .child(
                                text("▶")
                                    .font(TextStyle::new(23., 600.))
                                    .color(Color::BLACK),
                            ),
                    );
                    if action.is_none() {
                        action = node.src.as_ref().map(|src| Action {
                            kind: "play".into(),
                            url: Some(src.clone()),
                            index: None,
                            trigger: None,
                        });
                    }
                }
                frame
            }
            "button" => row()
                .self_start()
                .center()
                .gap(5.)
                .px(9.)
                .py(4.)
                .radius(7.)
                .border(1., color("#393939"))
                .hover_fill(color("#303030"))
                .children(
                    (!node.text.is_empty()).then(|| text(&node.text).color(tone(typography.tone))),
                )
                .children(kids()),
            "disclosure" => {
                let open = ctx.expanded.contains(key);
                let signal = Action {
                    kind: "disclosure".into(),
                    url: Some(key.into()),
                    index: None,
                    trigger: None,
                };
                let emit = on_action.clone();
                let mut group = col().gap(6.).child(
                    row()
                        .gap(6.)
                        .items_center()
                        .role("button")
                        .focusable(true)
                        .cursor(Cursor::Pointer)
                        .expanded(open)
                        .label(node.text.clone())
                        .on_press(move |s| emit(s, signal.clone()))
                        .child(text(if open { "⌄" } else { "›" }))
                        .child(text(&node.text).color(tone("default"))),
                );
                if open {
                    group = group.children(kids());
                }
                group
            }
            _ => col().children(kids()),
        };
        if let Some(mut action) = action {
            if let Some(url) = action
                .url
                .as_ref()
                .and_then(|u| images::http_url(ctx.base_url, u))
            {
                action.url = Some(url);
            }
            if !node.alt.is_empty() {
                view = view.label(node.alt.clone());
            }
            if action.kind == "image" {
                let trigger = format!("photo-{key}");
                view = view.key(trigger.clone()).press_on_return();
                action.trigger = Some(trigger);
            }
            view = view
                .role(if action.kind == "link" {
                    "link"
                } else {
                    "button"
                })
                .focusable(true)
                .cursor(Cursor::Pointer)
                .on_press(move |s| on_action(s, action.clone()));
        }
        if node.role == "heading" {
            view = view.role("heading");
        }
        style.apply(view.min_w(0.))
    }
    paint(
        node,
        ctx,
        ctx.key,
        Typography {
            tone: "default",
            size: 15.,
            line_height: 1.45,
            weight: 400.,
            italic: false,
            monospace: false,
        },
        active,
        on_action,
    )
    .w_full()
    .min_w(0.)
}
