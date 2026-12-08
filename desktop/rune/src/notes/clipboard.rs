use htmd::{
    HtmlToMarkdown,
    element_handler::{Context, Element, Handlers},
    options::{BulletListMarker, Options},
};
use pulldown_cmark::{Event, Parser, Tag, TagEnd, html};
use rune::ClipboardContent;

const MIME: &str = "text/markdown";

pub fn copy(source: &str) -> ClipboardContent {
    let mut rendered = String::new();
    let events = Parser::new_ext(
        source,
        pulldown_cmark::Options::ENABLE_STRIKETHROUGH
            | pulldown_cmark::Options::ENABLE_TASKLISTS
            | pulldown_cmark::Options::ENABLE_TABLES,
    )
    .map(|e| match e {
        Event::Html(s) | Event::InlineHtml(s) => Event::Text(s),
        other => other,
    });
    html::push_html(&mut rendered, events);
    ClipboardContent::new(source)
        .with_type(MIME, source.as_bytes().to_vec())
        .with_html(rendered)
}

pub fn paste(clip: &ClipboardContent, literal: bool, before: &str, after: &str) -> String {
    let plain = clip.text().replace("\r\n", "\n").replace('\r', "\n");
    if literal {
        return plain;
    }
    if let Some(md) = clip
        .custom_type(MIME)
        .and_then(|data| std::str::from_utf8(data).ok())
    {
        return md.to_owned();
    }
    // The web editor serializes references in plain text and as empty atoms in HTML.
    let rich = clip.html().filter(|html| {
        if html.contains("data-pm-slice") {
            return super::refs::references(&plain, &[]).is_empty();
        }
        html.split('<').skip(1).any(|element| {
            let tag = element
                .trim_start_matches('/')
                .split(|c: char| !c.is_ascii_alphanumeric())
                .next()
                .unwrap_or("");
            !matches!(
                tag.to_ascii_lowercase().as_str(),
                "" | "div" | "pre" | "code" | "span" | "br"
            )
        })
    });
    let mut source = match rich.and_then(|html| from_html(html).ok()) {
        Some(source) => source,
        None => plain,
    };
    let mut events = Parser::new_ext(&source, pulldown_cmark::Options::all());
    let first = events.next();
    let paragraph = matches!(first, Some(Event::Start(Tag::Paragraph)));
    let mut prose = paragraph;
    let mut last = first;
    for event in events {
        prose &= matches!(
            event,
            Event::Start(Tag::Paragraph)
                | Event::End(TagEnd::Paragraph)
                | Event::Text(_)
                | Event::SoftBreak
                | Event::HardBreak
        );
        last = Some(event);
    }
    let closed = matches!(last, Some(Event::End(end)) if end != TagEnd::Paragraph);
    if rich.is_none() && prose && source.contains('\n') {
        let mut previous_break = false;
        let mut text = String::with_capacity(source.len());
        for ch in source.chars() {
            if ch != '\n' {
                text.push(ch);
            } else if !previous_break {
                text.push_str("\n\n");
            }
            previous_break = ch == '\n';
        }
        return text;
    }
    if !paragraph && !before.is_empty() && !before.ends_with('\n') && !source.is_empty() {
        source.insert_str(0, "\n\n");
    }
    if closed && !after.starts_with('\n') {
        source.push_str("\n\n");
    }
    source
}

fn from_html(html: &str) -> Result<String, std::io::Error> {
    HtmlToMarkdown::builder()
        .options(Options {
            bullet_list_marker: BulletListMarker::Dash,
            ul_bullet_spacing: 1,
            ol_number_spacing: 1,
            ..Options::default()
        })
        .add_handler(vec!["br"], |_: &dyn Handlers, _: &Element| {
            Some("\n".into())
        })
        .add_handler(vec!["h4", "h5", "h6"], |h: &dyn Handlers, el: &Element| {
            Some(
                format!(
                    "\n\n{}\n\n",
                    h.walk_children_content(el.node, Context::INLINE)
                )
                .into(),
            )
        })
        .skip_tags(vec![
            "script", "style", "iframe", "object", "embed", "meta", "link",
        ])
        .build()
        .convert(html)
}
