use htmd::{
    HtmlToMarkdown,
    options::{BulletListMarker, Options},
};
use pulldown_cmark::{Event, Parser, html};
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

pub fn paste(clip: &ClipboardContent, literal: bool) -> String {
    let plain = clip.text().replace("\r\n", "\n");
    if literal {
        return plain;
    }
    if let Some(md) = clip
        .custom_type(MIME)
        .and_then(|bytes| std::str::from_utf8(bytes).ok())
    {
        return md.to_string();
    }
    let Some(html) = clip.html() else {
        return plain;
    };
    // Our web editor serializes references to Markdown in plain text and to empty atoms in HTML.
    if html.contains("data-pm-slice") && !super::refs::references(&plain, &[]).is_empty() {
        return plain;
    }
    // A code editor wrapping its plaintext in spans or a pre is still a Markdown paste.
    let rich = html
        .split('<')
        .skip(1)
        .filter_map(|tag| {
            tag.trim_start_matches('/')
                .split(|c: char| !c.is_ascii_alphanumeric())
                .next()
        })
        .any(|tag| {
            matches!(
                tag,
                "a" | "ol"
                    | "ul"
                    | "li"
                    | "table"
                    | "img"
                    | "del"
                    | "s"
                    | "b"
                    | "strong"
                    | "em"
                    | "i"
                    | "blockquote"
                    | "h1"
                    | "h2"
                    | "h3"
                    | "p"
            )
        });
    if !rich && !plain.is_empty() {
        return plain;
    }
    HtmlToMarkdown::builder()
        .options(Options {
            bullet_list_marker: BulletListMarker::Dash,
            ul_bullet_spacing: 1,
            ol_number_spacing: 1,
            ..Options::default()
        })
        .skip_tags(vec![
            "script", "style", "iframe", "object", "embed", "meta", "link",
        ])
        .build()
        .convert(html)
        .unwrap_or(plain)
}
