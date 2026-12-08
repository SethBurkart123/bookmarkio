//! Markdown is the editable backing store. Presentation ranges never enter the saved document.
mod clipboard;
pub mod navigation;
mod refs;
mod save;
use refs::{References, label};
pub use save::flush;
use serde_json::Value;
use std::ops::Range;

use pulldown_cmark::{Event, Options, Parser, Tag};
use rune::{Block, El, Key, KeyEvent, Mark, MarkRange, TextEdit, TextStyle, col};
use rune_kit::{Button, ButtonVariant, Kit};

const COMMANDS: &[(&str, &str)] = &[
    ("Mention", "@"),
    ("Compact", "@compact"),
    ("Full", "@card"),
    ("Page", "/page"),
    ("Text", ""),
    ("Heading 1", "# "),
    ("Heading 2", "## "),
    ("Heading 3", "### "),
    ("Bulleted list", "- "),
    ("Numbered list", "1. "),
    ("To-do list", "- [ ] "),
    ("Quote", "> "),
    ("Divider", "---\n"),
    ("Code block", "```\n\n```"),
];

#[derive(Clone)]
struct DraggedBlocks {
    page: String,
    at: Range<usize>,
    markdown: String,
}

#[derive(Default)]
pub struct NoteEditor {
    url: String,
    base_title: String,
    base_markdown: String,
    base_icon: String,
    title: TextEdit,
    body: TextEdit,
    pending_style: Option<(usize, &'static str)>,
    refs: References,
    tasks: Vec<Range<usize>>,
    margins: Vec<usize>,
    blocks: Vec<Range<usize>>,
    lists: Vec<Range<usize>>,
    drop_at: Option<usize>,
    embed_heights: std::collections::HashMap<(String, bool), f32>,
    images: Vec<(usize, Value)>,
    backlinks: Vec<Value>,
    backlinks_request: rune::Latest<Vec<Value>>,
    icon: String,
    icons_open: bool,
    href: Option<TextEdit>,
    embed_style: Option<bool>,
    paste: Option<(Range<usize>, String)>,
    paste_result: rune::Latest<Result<Option<(String, usize)>, String>>,
    error: Option<String>,
    created_page: rune::Latest<Result<String, String>>,
    create_anchor: Option<(Range<usize>, String)>,
    open_after_create: Option<String>,
    pub(super) open_creator: Option<(String, String)>,

    choice: usize,
    dismissed: bool,
}

fn encode(id: &str) -> String {
    id.chars()
        .map(|c| {
            if c.is_whitespace() || matches!(c, ']' | '%' | '|') {
                let mut buf = [0; 4];
                c.encode_utf8(&mut buf)
                    .bytes()
                    .map(|b| format!("%{b:02X}"))
                    .collect()
            } else {
                c.to_string()
            }
        })
        .collect()
}

impl NoteEditor {
    pub fn open(base: &str, id: &str, title: &str, markdown: &str, icon: &str) -> Self {
        let mut url = url::Url::parse(base).expect("server URL");
        url.path_segments_mut()
            .unwrap()
            .clear()
            .extend(["api", "pages", id]);
        let url = url.to_string();
        save::recover(
            &url,
            &[("title", title), ("markdown", markdown), ("icon", icon)],
        );
        let mut editor = Self {
            base_title: title.into(),
            base_icon: icon.to_owned(),
            icon: save::overlay(&url, "icon", icon),
            base_markdown: markdown.into(),
            title: TextEdit::new(save::overlay(&url, "title", title)),
            body: TextEdit::new(save::overlay(&url, "markdown", markdown)).allow_color(true),
            url,
            ..Self::default()
        };
        editor.decorate();
        let mut backlinks = url::Url::parse(&editor.url)
            .unwrap()
            .join("/api/pages")
            .unwrap();
        backlinks.query_pairs_mut().append_pair("page", id);
        let id = id.to_string();
        editor
            .backlinks_request
            .request(backlinks, move |url| match refs::read(url) {
                Some(Value::Array(items)) => {
                    items.into_iter().filter(|page| page["id"] != id).collect()
                }
                _ => vec![],
            });
        editor
    }

    fn decorate(&mut self) {
        let source = &self.body.text;
        let mut marks = Vec::new();
        let mut hidden = Vec::new();
        let mut replacements = Vec::new();
        let mut code = Vec::new();
        self.tasks.clear();
        self.margins.clear();
        self.blocks.clear();
        self.lists.clear();
        let mut depth = 0;
        self.images.clear();
        let mut blocks = vec![Block::Paragraph; source.bytes().filter(|&b| b == b'\n').count() + 1];
        let mut starts = vec![0];
        starts.extend(source.match_indices('\n').map(|(i, _)| i + 1));
        for (event, span) in Parser::new_ext(
            source,
            Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS,
        )
        .into_offset_iter()
        {
            let start = span.start;
            let raw = &source[span.clone()];
            let block = match &event {
                Event::Start(tag) => {
                    if depth == 0 && matches!(tag, Tag::List(_)) {
                        self.lists.push(span.clone());
                    }
                    let block = (depth == 0 && !matches!(tag, Tag::List(_)))
                        || (depth == 1 && matches!(tag, Tag::Item));
                    depth += 1;
                    block
                }
                Event::End(_) => {
                    depth -= 1;
                    false
                }
                Event::Rule => depth == 0,
                _ => false,
            };
            if block {
                let end = start + raw.trim_end_matches(['\r', '\n']).len();
                self.blocks.push(start..end);
            }
            let line = starts.partition_point(|&i| i <= span.start) - 1;
            let style = match event {
                Event::Start(Tag::Strong) => Some((Mark::Bold, 2)),
                Event::Start(Tag::Emphasis) => Some((Mark::Italic, 1)),
                Event::Start(Tag::Strikethrough) => Some((Mark::Strike, 2)),
                Event::Code(_) => {
                    code.push(span.clone());
                    Some((Mark::Code, raw.bytes().take_while(|&b| b == b'`').count()))
                }
                Event::Start(Tag::Heading { level, .. }) => {
                    blocks[line] = Block::Heading(level as u8);
                    let prefix = raw.bytes().take_while(|&b| b == b'#').count();
                    if raw.as_bytes().get(prefix) == Some(&b' ') {
                        hidden.push(span.start..span.start + prefix + 1);
                    }
                    None
                }
                Event::Start(Tag::Image { dest_url, .. }) => {
                    if url::Url::parse(&dest_url)
                        .is_ok_and(|u| matches!(u.scheme(), "http" | "https"))
                    {
                        let alt = raw
                            .strip_prefix("![")
                            .and_then(|s| s.split_once("]("))
                            .map_or("", |(v, _)| v);
                        self.images.push((start,serde_json::json!({"noteImage":true,"title":alt,"ui":{"kind":"image","src":dest_url.as_ref(),"alt":alt,"style":{"height":216,"fit":"contain"}}})));
                        hidden.push(span);
                    }
                    None
                }
                Event::Start(Tag::Link { dest_url, .. }) => {
                    if let Some(end) = raw.rfind("](").filter(|_| raw.starts_with('[')) {
                        hidden.extend([span.start..span.start + 1, span.start + end..span.end]);
                        marks.push(MarkRange::new(
                            span.start + 1..span.start + end,
                            Mark::Link(dest_url.into_string()),
                        ));
                    }
                    None
                }
                Event::Start(Tag::CodeBlock(_)) => {
                    code.push(span.clone());
                    for (idx, _) in starts
                        .iter()
                        .enumerate()
                        .skip(line)
                        .take_while(|(_, p)| **p < span.end)
                    {
                        blocks[idx] = Block::Code;
                    }
                    None
                }
                Event::Start(Tag::Item) => {
                    if let Some((marker, _)) = raw.split_once(' ') {
                        if matches!(marker, "-" | "*" | "+")
                            || marker.trim_end_matches(['.', ')']).parse::<usize>().is_ok()
                        {
                            let content = &raw[marker.len() + 1..];
                            let task = content.starts_with("[ ]")
                                || content.starts_with("[x]")
                                || content.starts_with("[X]");
                            let indent = (start - starts[line]) / 2;
                            if !task {
                                blocks[line] = if marker.len() == 1 {
                                    Block::Bullet(indent.min(3) as u8)
                                } else {
                                    Block::Numbered(indent.min(3) as u8)
                                };
                            }
                            hidden.push(start..start + marker.len() + 1);
                        }
                    }
                    None
                }
                Event::Start(Tag::BlockQuote(_)) => {
                    for (idx, at) in starts
                        .iter()
                        .copied()
                        .enumerate()
                        .skip(line)
                        .take_while(|(_, at)| *at < span.end)
                    {
                        if source[at..].starts_with("> ") {
                            blocks[idx] = Block::Quote;
                            hidden.push(at..at + 2);
                        }
                    }
                    None
                }
                Event::Rule => {
                    blocks[line] = Block::Rule;
                    let end = start + raw.trim_end_matches(['\r', '\n']).len();
                    hidden.push(start..end);
                    None
                }
                Event::TaskListMarker(done) => {
                    self.tasks.push(span.clone());
                    if done {
                        marks.push(MarkRange::new(span.clone(), Mark::Color("#51a2ff".into())));
                        let end = source[span.end..]
                            .find('\n')
                            .map_or(source.len(), |n| span.end + n);
                        if span.end < end {
                            marks.push(MarkRange::new(span.end..end, Mark::Strike));
                            marks
                                .push(MarkRange::new(span.end..end, Mark::Color("#a3a3a3".into())));
                        }
                    }
                    // The accessible checkbox is painted over this reserved space.
                    replacements.push((span, "\u{2003}\u{2002}".into()));
                    None
                }
                _ => None,
            };
            if let Some((mark, n)) = style.filter(|(_, n)| raw.len() > 2 * n) {
                let end = start + raw.len();
                marks.push(MarkRange::new(start + n..end - n, mark));
                hidden.extend([start..start + n, end - n..end]);
            }
        }
        for (i, _) in source.match_indices("\n\n") {
            if !code.iter().any(|r| r.contains(&i)) {
                hidden.push(i + 1..i + 2);
                self.margins.push(i);
            }
        }
        self.refs.in_text = refs::references(source, &code);
        for r in &self.refs.in_text {
            let name = if let Some((_, author)) = &r.creator {
                format!("@{author}")
            } else {
                match self.refs.records.get(&r.key()) {
                    Some(Value::Null) => if r.page {
                        "Removed page"
                    } else {
                        "Removed bookmark"
                    }
                    .to_owned(),
                    Some(record) => label(record),
                    None => r.id.clone(),
                }
            };
            if r.embed {
                hidden.push(r.at.clone());
            } else {
                marks.push(MarkRange::new(r.at.clone(), Mark::Pill(r.id.clone())));
                replacements.push((r.at.clone(), name));
            }
        }
        self.refs.load(&self.url);
        self.body.set_marks(marks);
        self.body.set_blocks(blocks);
        self.body.set_concealed(hidden);
        self.body.set_replacements(replacements);
    }

    fn edited(&mut self) {
        if let Some((start, delim)) = self.pending_style.take() {
            let end = self.body.focus;
            if end > start
                && self.base_markdown.get(..start) == self.body.text.get(..start)
                && self.base_markdown.get(start..) == self.body.text.get(end..)
                && self.body.text.is_char_boundary(start)
            {
                let typed = self.body.text[start..end].to_owned();
                // Replace the just-typed edit so undo removes the text and its formatting together.
                self.body.undo();
                self.body.set_caret(start);
                self.body.undo_group(|body| {
                    body.insert(&format!("{delim}{typed}{delim}"));
                    body.set_caret(end + delim.len());
                });
            }
        }
        self.href = None;
        self.paste = None;
        self.error = None;
        self.paste_result.cancel();
        self.decorate();
        save::schedule(&self.url, "markdown", &self.body.text, &self.base_markdown);
        self.base_markdown.clone_from(&self.body.text);
        self.choice = 0;
        self.dismissed = false;
        let query = self.mention().map(|(_, q)| q.to_string());
        self.refs.search(&self.url, query.as_deref());
    }

    pub fn set_waker(&self, wake: rune::Waker) {
        self.created_page.set_waker(wake.clone());
        self.backlinks_request.set_waker(wake.clone());
        self.paste_result.set_waker(wake.clone());
        self.refs.wake(wake);
    }
    pub fn poll(&mut self) -> bool {
        if let Some(result) = self.created_page.take() {
            match result {
                Ok(id) => {
                    if let Some((range, _)) = self
                        .create_anchor
                        .take()
                        .filter(|(r, t)| self.body.text.get(r.clone()) == Some(t))
                    {
                        self.body.set_selection(range.start, range.end);
                        self.body.insert(&format!("[[page:{id}]]"));
                        self.edited();
                    }
                    self.open_after_create = Some(id);
                }
                Err(e) => {
                    self.create_anchor = None;
                    self.error = Some(e);
                }
            }
            return true;
        }
        if let Some(items) = self.backlinks_request.take() {
            self.backlinks = items;
            return true;
        }
        if let Some(result) = self.paste_result.take() {
            match result {
                Ok(Some((id, choice))) => {
                    if let Some((range, _)) = self
                        .paste
                        .take()
                        .filter(|(range, url)| self.body.text.get(range.clone()) == Some(url))
                    {
                        self.insert_ref(
                            range,
                            false,
                            &id,
                            match choice {
                                2 => Some(true),
                                3 => Some(false),
                                _ => None,
                            },
                        );
                    }
                }
                Ok(None) => self.paste = None,
                Err(e) => {
                    self.paste = None;
                    self.error = Some(e)
                }
            }
            return true;
        }
        if self.refs.poll() {
            self.decorate();
            true
        } else {
            false
        }
    }
    pub fn take_opened_page(&mut self) -> Option<String> {
        self.open_after_create.take()
    }
    fn choose_icon(&mut self, icon: &str) {
        self.icon = icon.into();
        self.icons_open = false;
        save::schedule(&self.url, "icon", &self.icon, &self.base_icon);
        self.base_icon.clone_from(&self.icon);
    }
    fn mention(&self) -> Option<(Range<usize>, &str)> {
        let (a, b) = self.body.range();
        if a != b || self.dismissed {
            return None;
        }
        let start = self.body.text[..a].rfind('@')?;
        let before = &self.body.text[..start];
        if before
            .chars()
            .next_back()
            .is_some_and(|c| !c.is_whitespace())
        {
            return None;
        }
        let query = &self.body.text[start + 1..a];
        (!query.starts_with(char::is_whitespace) && !query.contains(['\n', '@']))
            .then_some((start..a, query))
    }
    fn pick(&mut self, i: usize) {
        let Some((range, _)) = self.mention() else {
            return;
        };
        let Some((page, v)) = self.refs.hits.get(i) else {
            return;
        };
        if v["id"].is_null()
            && let (Some(plugin), Some(author)) = (v["plugin"].as_str(), v["author"].as_str())
        {
            let author = encode(author);
            let token = format!("[[creator:{plugin}:{author}]] ");
            self.body.set_selection(range.start, range.end);
            self.body.insert(&token);
            self.edited();
            return;
        }
        let Some(id) = v["id"].as_str() else { return };
        let page = *page;
        let id = id.to_owned();
        let display = self.embed_style.take().filter(|_| !page);
        self.insert_ref(range, page, &id, display);
    }
    fn paste_as(&mut self, i: usize) {
        if i == 0 {
            self.paste = None;
            return;
        }
        let Some((_, url)) = &self.paste else { return };
        self.paste_result
            .request((self.url.clone(), url.clone()), move |(base, url)| {
                refs::bookmark_from_url(&base, &url, i == 4).map(|found| found.map(|id| (id, i)))
            });
    }
    fn insert_ref(&mut self, range: Range<usize>, page: bool, id: &str, display: Option<bool>) {
        let kind = if page { "page" } else { "bookmark" };
        let escaped = encode(id);
        let mut token = format!(
            "[[{kind}:{escaped}{}]]",
            if display == Some(true) {
                "|compact"
            } else {
                ""
            }
        );
        if display.is_some() {
            token.insert(0, '!');
            if range.start > 0 && !self.body.text[..range.start].ends_with('\n') {
                token.insert(0, '\n');
            }
            if !self.body.text[range.end..].starts_with('\n') {
                token.push('\n');
            }
        } else if self.body.text[range.end..]
            .chars()
            .next()
            .is_none_or(|c| !c.is_whitespace())
        {
            token.push(' ');
        }
        self.body.set_selection(range.start, range.end);
        self.body.insert(&token);
        self.edited();
    }

    fn ref_at(&self, at: usize) -> Option<&refs::Reference> {
        self.refs
            .in_text
            .iter()
            .find(|r| !r.page && r.creator.is_none() && (r.at.contains(&at) || r.at.end == at))
    }
    fn ref_menu(r: &refs::Reference) -> rune::PopupMenu {
        let active = if !r.embed {
            "Mention"
        } else if r.compact {
            "Compact"
        } else {
            "Full"
        };
        rune::PopupMenu::new().items(
            ["Mention", "Compact", "Full"]
                .map(|label| rune::PopupItem::new(label, label).checked(label == active)),
        )
    }
    fn switch_display(&mut self, at: usize, pick: &str) {
        let Some(r) = self.ref_at(at).cloned() else {
            return;
        };
        let mode = match pick {
            "Mention" => None,
            "Compact" => Some(true),
            "Full" => Some(false),
            _ => return,
        };
        if r.embed == mode.is_some() && (!r.embed || r.compact == mode.unwrap_or(false)) {
            return;
        }
        self.insert_ref(r.at, false, &r.id, mode);
    }
    fn toggle_task(&mut self, range: Range<usize>) {
        let next = if self
            .body
            .text
            .get(range.clone())
            .is_some_and(|s| s.eq_ignore_ascii_case("[x]"))
        {
            "[ ]"
        } else {
            "[x]"
        };
        let (anchor, focus) = (self.body.anchor, self.body.focus);
        self.body.set_selection(range.start, range.end);
        self.body.insert(next);
        self.body.set_selection(anchor, focus);
        self.edited();
    }
    fn slash(&self) -> Option<(Range<usize>, &str)> {
        let (a, b) = self.body.range();
        if self.dismissed || a != b {
            return None;
        }
        let start = self.body.text[..a].rfind('\n').map_or(0, |n| n + 1);
        let query = self.body.text[start..a].strip_prefix('/')?;
        Some((start..a, query))
    }

    fn commands(&self) -> Vec<(&'static str, &'static str)> {
        let Some((_, query)) = self.slash() else {
            return Vec::new();
        };
        let query = query.to_lowercase();
        COMMANDS
            .iter()
            .copied()
            .filter(|(label, _)| label.to_lowercase().contains(&query))
            .collect()
    }

    fn command(&mut self, syntax: &str) {
        let Some((range, _)) = self.slash() else {
            return;
        };
        if syntax == "/page" {
            if self.created_page.is_pending() {
                return;
            }
            let Ok(base) = url::Url::parse(&self.url) else {
                return;
            };
            let parent = base
                .path_segments()
                .and_then(|mut it| it.next_back())
                .unwrap_or_default()
                .to_owned();
            self.create_anchor = Some((range.clone(), self.body.text[range].to_owned()));
            self.dismissed = true;
            self.created_page.request((base, parent), |(base, parent)| {
                let url = base.join("/api/pages").map_err(|e| e.to_string())?;
                let mut reply = ureq::post(url.as_str())
                    .send_json(serde_json::json!({"parentId":parent}))
                    .map_err(|e| e.to_string())?;
                let page: Value = reply.body_mut().read_json().map_err(|e| e.to_string())?;
                page["id"]
                    .as_str()
                    .map(str::to_owned)
                    .ok_or_else(|| "The server returned no page ID".into())
            });
            return;
        }
        let start = range.start;
        self.body.set_selection(start, range.end);
        self.embed_style = match syntax {
            "@compact" => Some(true),
            "@card" => Some(false),
            _ => None,
        };
        self.body.insert(if self.embed_style.is_some() {
            "@"
        } else {
            syntax
        });
        if syntax == "```\n\n```" {
            self.body.set_caret(start + 4);
        }
        self.edited();
    }

    fn format(&mut self, delim: &'static str) {
        let (start, end) = self.body.range();
        if start == end {
            let closing = self.body.marks().iter().any(|m| {
                m.end == end
                    && matches!(
                        (&m.mark, delim),
                        (Mark::Bold, "**")
                            | (Mark::Italic, "*")
                            | (Mark::Strike, "~~")
                            | (Mark::Code, "`")
                    )
            });
            if closing && self.body.text[end..].starts_with(delim) {
                self.body.set_caret(end + delim.len());
                self.pending_style = None;
            } else {
                self.body.break_history_group();
                self.pending_style =
                    (self.pending_style != Some((start, delim))).then_some((start, delim));
            }
            return;
        }
        if self.body.selected().contains('\n') {
            self.format_blocks(start..end, delim);
            return;
        }
        let content = self.body.selected().to_owned();
        let remove =
            self.body.text[..start].ends_with(delim) && self.body.text[end..].starts_with(delim);
        let inner = if remove {
            start - delim.len()
        } else {
            start + delim.len()
        };
        self.body.undo_group(|body| {
            if remove {
                body.set_selection(inner, end + delim.len());
                body.insert(&content);
            } else {
                body.insert(&format!("{delim}{content}{delim}"));
            }
            body.set_caret(inner + content.len());
        });
        self.body.set_selection(inner, inner + content.len());
        self.edited();
    }
    fn format_blocks(&mut self, selection: Range<usize>, delim: &str) {
        let source = &self.body.text;
        let mut runs: Vec<Range<usize>> = Vec::new();
        let mut in_code = false;
        for (event, span) in Parser::new_ext(
            source,
            Options::ENABLE_TASKLISTS | Options::ENABLE_STRIKETHROUGH,
        )
        .into_offset_iter()
        {
            match event {
                Event::Start(Tag::CodeBlock(_)) => in_code = true,
                Event::End(pulldown_cmark::TagEnd::CodeBlock) => in_code = false,
                Event::Text(_) if !in_code => {
                    let mut from = span.start.max(selection.start);
                    let to = span.end.min(selection.end);
                    let refs = &self.refs.in_text;
                    let first = refs.partition_point(|r| r.at.end <= from);
                    let mut append = |from: usize, to: usize| {
                        if from >= to {
                            return;
                        }
                        if let Some(previous) = runs.last_mut().filter(|r| r.end == from) {
                            previous.end = to;
                        } else {
                            runs.push(from..to);
                        }
                    };
                    for atom in refs[first..].iter().take_while(|r| r.at.start < to) {
                        append(from, atom.at.start);
                        from = from.max(atom.at.end);
                    }
                    append(from, to);
                }
                Event::Code(_)
                    if delim == "`"
                        && selection.start <= span.start
                        && span.end <= selection.end =>
                {
                    runs.push(span.start + 1..span.end - 1);
                }
                _ => {}
            }
        }
        for run in &mut runs {
            let fragment = &source[run.clone()];
            let trimmed = fragment.trim_start();
            run.start += fragment.len() - trimmed.len();
            run.end = run.start + trimmed.trim_end().len();
        }
        runs.retain(|r| !r.is_empty());
        if runs.is_empty() {
            return;
        }
        let marked = |r: &Range<usize>| {
            source[..r.start].ends_with(delim) && source[r.end..].starts_with(delim)
        };
        let remove = runs.iter().all(marked);
        let mut range = selection;
        if remove {
            range.start = range.start.min(runs[0].start - delim.len());
            range.end = range.end.max(runs.last().unwrap().end + delim.len());
        }
        let mut result = source[range.clone()].to_string();
        for run in runs.iter().rev() {
            let a = run.start - range.start;
            let b = run.end - range.start;
            if remove {
                result.replace_range(b..b + delim.len(), "");
                result.replace_range(a - delim.len()..a, "");
            } else if !marked(run) {
                result.insert_str(b, delim);
                result.insert_str(a, delim);
            }
        }
        self.body.set_selection(range.start, range.end);
        self.body.insert(&result);
        self.body
            .set_selection(range.start, range.start + result.len());
        self.edited();
    }
    fn move_blocks(&mut self, from: &DraggedBlocks, target: usize) {
        let text = &self.body.text;
        if self.url != from.page || text.get(from.at.clone()) != Some(from.markdown.as_str()) {
            return;
        }
        let mut cut = from.at.clone();
        let trailing = text[cut.end..]
            .bytes()
            .take_while(|&c| c == b'\n')
            .take(2)
            .count();
        cut.end += trailing;
        if trailing == 0 && cut.end == text.len() {
            cut.start -= text[..cut.start]
                .bytes()
                .rev()
                .take_while(|&c| c == b'\n')
                .take(2)
                .count();
        }
        if target > text.len() || (cut.start..=cut.end).contains(&target) {
            return;
        }
        let dest = if target < cut.start {
            target
        } else {
            target - cut.len()
        };
        let mut reordered = text.clone();
        reordered.replace_range(cut, "");
        let at_end = dest == reordered.len();
        let (left, right) = if at_end {
            (target.saturating_sub(1), from.at.start)
        } else {
            (from.at.end.saturating_sub(1), target)
        };
        let gap = if self
            .lists
            .iter()
            .any(|l| l.contains(&left) && l.contains(&right))
        {
            "\n"
        } else {
            "\n\n"
        };
        let insert = if at_end {
            format!("{gap}{}", from.markdown)
        } else {
            format!("{}{gap}", from.markdown)
        };
        reordered.insert_str(dest, &insert);
        self.body.break_history_group();
        self.body.set_selection(0, self.body.text.len());
        self.body.insert(&reordered);
        self.body
            .set_caret(dest + if at_end { gap.len() } else { 0 });
        self.edited();
    }

    fn link(&mut self) {
        let Some(entry) = self.href.take() else {
            return;
        };
        let (a, b) = self.body.range();
        let selected = self.body.selected().to_owned();
        let current = self
            .body
            .marks()
            .iter()
            .find(|m| m.start <= a && b <= m.end && matches!(m.mark, Mark::Link(_)))
            .cloned();
        let mut replace = a..b;
        let mut label = selected;
        if let Some(m) = current.filter(|m| {
            m.start > 0
                && self.body.text[..m.start].ends_with('[')
                && self.body.text[m.end..].starts_with("](")
        }) {
            if let Some(end) = self.body.text[m.end + 2..].find(')') {
                replace = m.start - 1..m.end + 3 + end;
                label = self.body.text[m.start..m.end].to_owned();
            }
        }
        let value = if entry.text.is_empty() {
            label
        } else {
            format!("[{label}](<{}>)", entry.text.trim().replace('>', "%3E"))
        };
        self.body.set_selection(replace.start, replace.end);
        self.body.insert(&value);
        self.edited();
    }
    fn key(&mut self, event: &KeyEvent) -> bool {
        if matches!(
            event.key,
            Key::Left
                | Key::Right
                | Key::Up
                | Key::Down
                | Key::Home
                | Key::End
                | Key::Escape
                | Key::Enter
                | Key::Backspace
                | Key::Delete
        ) || event.is_command('a')
            || event.is_command('z')
        {
            self.pending_style = None;
        }
        if event.key == Key::Escape && self.mention().is_some() {
            self.dismissed = true;
            self.refs.search(&self.url, None);
            return true;
        }
        let commands = self.commands();
        let menu_len = if self.paste.is_some() {
            5
        } else if self.mention().is_some() {
            self.refs.hits.len()
        } else {
            commands.len()
        };
        if menu_len > 0 {
            match event.key {
                Key::Down => {
                    self.choice = (self.choice + 1) % menu_len;
                    return true;
                }
                Key::Up => {
                    self.choice = (self.choice + menu_len - 1) % menu_len;
                    return true;
                }
                Key::Enter | Key::Tab => {
                    let i = self.choice.min(menu_len - 1);
                    if self.paste.is_some() {
                        self.paste_as(i)
                    } else if self.mention().is_some() {
                        self.pick(i)
                    } else {
                        self.command(commands[i].1)
                    }
                    return true;
                }
                Key::Escape => {
                    self.dismissed = true;
                    self.paste = None;
                    return true;
                }
                _ => {
                    self.paste = None;
                }
            }
        }
        if matches!(event.key, Key::Enter | Key::Tab) && self.body.current_block() != Block::Code {
            let (a, b) = self.body.range();
            let line = self.body.line_of_byte(a);
            let range = self.body.line_range(line);
            let full = &self.body.text[range.clone()];
            let indent = full.len() - full.trim_start_matches(' ').len();
            let (marker, rest) = full[indent..].split_once(' ').unwrap_or(("", ""));
            let number = marker
                .strip_suffix('.')
                .and_then(|v| v.parse::<usize>().ok());
            if a == b && (matches!(marker, "-" | "*" | "+") || number.is_some()) {
                let task = rest.starts_with("[ ] ")
                    || rest.starts_with("[x] ")
                    || rest.starts_with("[X] ");
                let empty = rest.trim().is_empty() || (task && rest[4..].trim().is_empty());
                if event.key == Key::Tab || (empty && indent > 0) {
                    let lifting = event.key == Key::Enter || event.mods.shift;
                    let parent = self.body.text[..range.start]
                        .lines()
                        .rev()
                        .take_while(|line| !line.trim().is_empty())
                        .map(|line| {
                            (
                                line.len() - line.trim_start_matches(' ').len(),
                                line.trim_start(),
                            )
                        })
                        .find(|(depth, _)| {
                            if lifting {
                                *depth < indent
                            } else {
                                *depth <= indent
                            }
                        });
                    let Some((depth, previous)) = parent else {
                        return true;
                    };
                    let Some((parent_marker, _)) = previous.split_once(' ') else {
                        return true;
                    };
                    let parent_number = parent_marker
                        .strip_suffix('.')
                        .and_then(|s| s.parse::<usize>().ok());
                    if !matches!(parent_marker, "-" | "*" | "+") && parent_number.is_none() {
                        return true;
                    }
                    if !lifting && depth != indent {
                        return true;
                    }
                    let new_indent = if lifting {
                        depth
                    } else {
                        indent + parent_marker.len() + 1
                    };
                    let new_marker = if number.is_some() {
                        format!(
                            "{}.",
                            if lifting {
                                parent_number.unwrap_or(0).saturating_add(1)
                            } else {
                                1
                            }
                        )
                    } else {
                        marker.to_owned()
                    };
                    let prefix = format!("{}{new_marker} ", " ".repeat(new_indent));
                    let old = indent + marker.len() + 1;
                    // Move the item's children with it. Replace the subtree in one undo operation.
                    let mut replacement = prefix.clone() + rest;
                    let mut end = range.end;
                    for child in self.body.text[range.end..].split('\n').skip(1) {
                        let child_indent = child.len() - child.trim_start_matches(' ').len();
                        if child_indent <= indent {
                            break;
                        }
                        replacement.push('\n');
                        replacement.push_str(&" ".repeat(new_indent));
                        replacement.push_str(&child[indent..]);
                        end += 1 + child.len();
                    }
                    self.body.undo_group(|body| {
                        body.set_selection(range.start, end);
                        body.insert(&replacement);
                        body.set_caret(
                            range.start + prefix.len() + a.saturating_sub(range.start + old),
                        );
                    });
                } else {
                    if empty {
                        self.body.undo_group(|body| {
                            body.set_selection(range.start, range.end);
                            body.insert("\n");
                        });
                    } else {
                        let marker = number
                            .map(|n| format!("{}.", n.saturating_add(1)))
                            .unwrap_or_else(|| marker.into());
                        self.body.insert(&format!(
                            "\n{}{marker} {}",
                            " ".repeat(indent),
                            if task { "[ ] " } else { "" }
                        ));
                    }
                }
                self.edited();
                return true;
            }
        }
        if let Some(delim) = [
            ('b', false, "**"),
            ('i', false, "*"),
            ('s', true, "~~"),
            ('e', false, "`"),
        ]
        .iter()
        .find_map(|(c, shift, d)| {
            (event.is_command(*c) && event.mods.shift == *shift).then_some(*d)
        }) {
            self.format(delim);
            return true;
        }
        false
    }
}

pub fn embed(s: &crate::State, v: &Value, compact: bool, width: f32) -> El {
    let theme = rune::tok::theme(true);
    let image = |src: &str, w: f32, h: f32, fit| {
        let mut photo = rune::el().size(w, h).radius(8.).clip_rounded(8.);
        if let Some(bitmap) = s
            .images
            .as_ref()
            .and_then(|cache| cache.get(s.base.as_str(), src, w))
        {
            photo = photo.pixels_fit(bitmap.pixels(), fit);
        }
        photo
    };
    if v["noteImage"] == true {
        return image(
            crate::field(&v["ui"], "src"),
            width,
            216.,
            rune::SurfaceFit::Fit,
        )
        .label(crate::field(v, "title"));
    }
    if !compact {
        return crate::item(s, v, width);
    }
    let mut line = rune::row()
        .w(width)
        .h(114.)
        .padding(12.)
        .gap(16.)
        .items_center()
        .fill(theme.card)
        .radius(10.)
        .border(1., theme.card_border);
    if let Some(url) = v["attachments"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|a| a["type"] != "other")
        .find_map(|a| {
            a["thumbnail"]
                .as_str()
                .or(a["poster"].as_str())
                .or_else(|| {
                    (a["type"] == "image")
                        .then(|| a["src"].as_str().or(a["url"].as_str()))
                        .flatten()
                })
        })
    {
        line = line.child(image(url, 160., 90., rune::SurfaceFit::Fill));
    }
    let mut summary = col().min_w(0.).grow(1.).gap(4.).child(
        rune::text(label(v))
            .max_lines(2)
            .font(TextStyle::new(16., 500.))
            .color(theme.text),
    );
    if let Some(author) = v["author"].as_str() {
        summary = summary.child(
            rune::text(author.to_owned())
                .font(TextStyle::new(14., 400.))
                .color(theme.text_secondary),
        );
    }
    let host = v["url"]
        .as_str()
        .and_then(|u| url::Url::parse(u).ok())
        .and_then(|u| u.host_str().map(str::to_owned))
        .unwrap_or_default();
    let id = crate::field(v, "id").to_string();
    line.child(
        summary.child(
            rune::row()
                .gap(5.)
                .items_center()
                .child(crate::icons::scope(s, crate::field(v, "plugin")))
                .child(
                    rune::text(host)
                        .font(TextStyle::new(12., 400.))
                        .color(theme.text_secondary),
                ),
        ),
    )
    .on_press(move |s: &mut crate::State| s.open(&id))
}

pub fn view_with<S: 'static>(
    note: &NoteEditor,
    compact: bool,
    icon: impl Fn(&str) -> El,
    get: fn(&mut S) -> &mut NoteEditor,
    card: impl Fn(&Value, bool) -> El,
    open: impl Fn(&mut S, bool, &str) + Copy + 'static,
) -> El {
    let kit = Kit::neutral(true);
    let mut body = rune::text_input(&note.body, TextStyle::new(16., 400.).lh(25.))
        .w_full()
        .min_h(160.)
        .key("note-content")
        .label("Page content")
        .color(kit.c.text_base)
        .placeholder("Write, or press / for commands", kit.c.text_faint)
        .return_inserts_newline(true)
        .on_edit(move |s: &mut S| &mut get(s).body)
        .on_input_copy(move |s: &mut S, _, _| {
            let value = get(s).body.selected();
            (!value.is_empty()).then(|| clipboard::copy(value))
        })
        .on_input_paste(move |s: &mut S, clip, _| {
            let n = get(s);
            let (start, end) = n.body.range();
            let literal = n.body.current_block() == Block::Code;
            let value = clipboard::paste(clip, literal, &n.body.text[..start], &n.body.text[end..]);
            if value.is_empty() {
                return false;
            }
            n.body.insert(&value);
            n.edited();
            if !value.contains(char::is_whitespace)
                && url::Url::parse(&value).is_ok_and(|url| matches!(url.scheme(), "http" | "https"))
            {
                n.paste = Some((start..start + value.len(), value));
            }
            true
        })
        .field_menu(
            move |s: &mut S, ctx, menu| {
                let n = get(s);
                match n.ref_at(ctx.hit_offset().unwrap_or(ctx.caret())) {
                    Some(r) => menu.separator().submenu("Show as", NoteEditor::ref_menu(r)),
                    None => menu,
                }
            },
            move |s: &mut S, id, ctx, _| {
                get(s).switch_display(ctx.hit_offset().unwrap_or(ctx.caret()), id)
            },
        )
        .on_key_preview(move |s: &mut S, e, _| get(s).key(e))
        .on_input_change(move |s: &mut S, _| {
            let note = get(s);
            if note.body.text != note.base_markdown {
                note.edited();
            }
        })
        .on_input_press(move |s: &mut S, p, tx| {
            let Some(at) = p.glyph_offset() else {
                return false;
            };
            let n = get(s);
            n.paste = None;
            n.pending_style = None;
            if let Some(r) = n.refs.in_text.iter().find(|r| r.at.contains(&at)) {
                if let Some(creator) = &r.creator {
                    n.open_creator = Some(creator.clone());
                    return true;
                }
                let page = r.page;
                let id = r.id.clone();
                open(s, page, &id);
                return true;
            }
            if let Some(range) = n.tasks.iter().find(|range| range.contains(&at)).cloned() {
                n.toggle_task(range);
                return true;
            }
            if let Some(url) = n
                .body
                .marks()
                .iter()
                .filter(|m| m.range().contains(&at))
                .find_map(|m| m.mark.link_url())
            {
                if url::Url::parse(url)
                    .is_ok_and(|v| matches!(v.scheme(), "http" | "https" | "mailto"))
                {
                    let _ = tx.open_url(url);
                    return true;
                }
            }
            false
        });
    let (a, b) = note.body.range();
    if a != b
        && (note.body.focused || note.href.is_some())
        && !note
            .refs
            .in_text
            .iter()
            .any(|r| r.at.start == a && r.at.end == b)
    {
        let mut bar = rune::row().gap(2.).items_center();
        if let Some(href) = &note.href {
            bar = bar.child(
                rune::text_input(href, TextStyle::new(14., 400.))
                    .key("note-link-url")
                    .w(232.)
                    .single_line()
                    .color(kit.c.text_base)
                    .placeholder("Paste a link", kit.c.text_faint)
                    .on_edit(move |s: &mut S| get(s).href.as_mut().unwrap())
                    .on_submit(move |s: &mut S, tx| {
                        get(s).link();
                        tx.focus("note-content", false);
                    }),
            );
        } else {
            for (title, delim) in [
                ("Bold", "**"),
                ("Italic", "*"),
                ("Strikethrough", "~~"),
                ("Code", "`"),
            ] {
                bar = bar.child(
                    Button::new(title)
                        .variant(ButtonVariant::Ghost)
                        .on_press(move |s: &mut S| get(s).format(delim))
                        .build(&kit),
                );
            }
            bar = bar.child(rune::text("Link").color(kit.c.text_base).on_press_tx(
                move |s: &mut S, tx| {
                    let n = get(s);
                    let url = n
                        .body
                        .marks()
                        .iter()
                        .find(|m| m.start <= a && b <= m.end && m.mark.link_url().is_some())
                        .and_then(|m| m.mark.link_url())
                        .unwrap_or("");
                    n.href = Some(TextEdit::new(url));
                    tx.focus_when_shown("note-link-url", false);
                },
            ));
        }
        body = body.line_widget(a, 32., bar);
    }
    for range in &note.tasks {
        let checked = note.body.text[range.clone()].eq_ignore_ascii_case("[x]");
        let at = range.start;
        let r = range.clone();
        let line = note.body.text[range.end..]
            .lines()
            .next()
            .unwrap_or("")
            .trim();
        let name = format!("Task item checkbox for {line}");
        let theme = rune::tok::theme(true);
        let cb = rune::el()
            .size(16., 16.)
            .radius(4.)
            .border(
                1.5,
                if checked {
                    kit.c.text_accent
                } else {
                    theme.text_secondary
                },
            )
            .fill(if checked {
                kit.c.text_accent
            } else {
                theme.card
            })
            .center()
            .child(
                rune::text(if checked { "✓" } else { "" })
                    .font(TextStyle::new(12., 700.))
                    .color(theme.text),
            )
            .role("checkbox")
            .label(name)
            .checked(checked)
            .focusable(true)
            .key(format!("note-task-{at}"))
            .focus_ring(2., 1., kit.c.text_accent)
            .on_press(move |s: &mut S| get(s).toggle_task(r.clone()));
        body = body.line_widget(at, 0.1, rune::el().child(cb.absolute(0., -20.)));
    }
    let active_blocks = if !note.body.focused {
        None
    } else {
        let first = note
            .blocks
            .partition_point(|r| r.end < a || (a != b && r.end == a));
        let last = if a == b {
            first + 1
        } else {
            note.blocks.partition_point(|r| r.start < b)
        };
        note.blocks.get(first..last).and_then(|blocks| {
            let range = blocks.first()?.start..blocks.last()?.end;
            (blocks.len() < note.blocks.len() && (a != b || range.start <= a)).then_some(range)
        })
    };
    let has_targets = active_blocks.is_some() || note.refs.in_text.iter().any(|r| r.embed);
    if let Some(at) = active_blocks {
        let first = at.start;
        let handle = rune::text("⠿")
            .center()
            .size(24., 24.)
            .color(kit.c.text_faint)
            .key("note-block-grip")
            .label(if a == b {
                "Move block"
            } else {
                "Move selected blocks"
            })
            .drag_payload(DraggedBlocks {
                page: note.url.clone(),
                markdown: note.body.text[at.clone()].to_owned(),
                at,
            });
        body = body.line_widget(first, 0.1, rune::el().child(handle.absolute(-24., -23.)));
    }
    let drop_slot = |target: usize| {
        rune::el()
            .w_full()
            .h(8.)
            .key(format!("note-drop-{target}"))
            .center()
            .child(
                rune::el()
                    .w_full()
                    .h(2.)
                    .fill(if note.drop_at == Some(target) {
                        kit.c.text_accent
                    } else {
                        rune::Color::TRANSPARENT
                    }),
            )
            .on_payload_hover(move |s: &mut S, hover, _| {
                let note = get(s);
                if hover.phase() == rune::PayloadHoverPhase::Leave {
                    if note.drop_at == Some(target) {
                        note.drop_at = None;
                    }
                } else {
                    note.drop_at = Some(target);
                }
            })
            .on_payload_drop_as(move |s: &mut S, from: &DraggedBlocks, _, _| {
                get(s).move_blocks(from, target)
            })
    };
    for &at in &note.margins {
        let target = if has_targets {
            drop_slot(at + 2)
        } else {
            rune::el()
        };
        body = body.line_widget(at, 6., target);
    }
    if has_targets {
        for block in note.blocks.iter().skip(1) {
            if !note.body.text[..block.start].ends_with("\n\n") {
                body = body.line_widget(block.start, 0.1, drop_slot(block.start));
            }
        }
        body = body.line_widget(0, 1., drop_slot(0));
        body = body.line_widget(note.body.text.len(), 1., drop_slot(note.body.text.len()));
    }
    for reference in note.refs.in_text.iter().filter(|r| r.embed) {
        let child = match note.refs.records.get(&reference.key()) {
            Some(Value::Null) => rune::text("Removed bookmark"),
            Some(record) => card(record, reference.compact),
            None => rune::text("Loading bookmark…"),
        };
        let at = reference.at.start;
        let key = format!("note-display-{at}");
        let r = reference.clone();
        let switch = rune::text("⌄")
            .label("Show as")
            .role("button")
            .focusable(true)
            .center()
            .size(26., 24.)
            .radius(5.)
            .fill(kit.c.layer_02)
            .key(key.clone())
            .group_opacity(0., 1.)
            .on_press_tx(move |_: &mut S, tx| {
                let menu = NoteEditor::ref_menu(&r);
                tx.popup_menu(menu, key.clone(), move |s: &mut S, id, _| {
                    if let Some(id) = id {
                        get(s).switch_display(at, id);
                    }
                });
            });
        let measure_key = (reference.id.clone(), reference.compact);
        let height = note
            .embed_heights
            .get(&measure_key)
            .copied()
            .unwrap_or(if reference.compact { 114. } else { 80. });
        let child = child
            .shrink_by(0.)
            .on_layout_tx(move |s: &mut S, [_, _, _, h], tx| {
                let height = h.clamp(24., 800.);
                if get(s)
                    .embed_heights
                    .get(&measure_key)
                    .is_some_and(|prev| (prev - height).abs() < 1.)
                {
                    tx.live_only();
                } else {
                    get(s).embed_heights.insert(measure_key.clone(), height);
                }
            });
        let payload = DraggedBlocks {
            page: note.url.clone(),
            at: reference.at.clone(),
            markdown: note.body.text[reference.at.clone()].to_owned(),
        };
        let handle = rune::text("⠿")
            .center()
            .size(26., 24.)
            .radius(5.)
            .fill(kit.c.layer_02)
            .color(kit.c.text_faint)
            .label("Move bookmark block")
            .key(format!("note-drag-{at}"))
            .group_opacity(0., 1.)
            .drag_payload(payload.clone());
        let child = col()
            .w_full()
            .hover_group()
            .key(format!("note-embed-{at}"))
            .drag_payload(payload)
            .child(child)
            .child(switch.absolute(4., 4.))
            .child(handle.absolute(34., 4.));
        body = body.line_widget(reference.at.start, height, child);
    }
    for (at, image) in &note.images {
        body = body.line_widget(*at, 216., card(image, false));
    }
    let commands = note.commands();
    let menu_labels: Vec<_> = if note.paste.is_some() {
        ["URL", "Mention", "Compact", "Full", "Save as bookmark"]
            .map(str::to_owned)
            .to_vec()
    } else if note.mention().is_some() {
        note.refs.hits.iter().map(|(_, v)| label(v)).collect()
    } else {
        commands
            .iter()
            .map(|(label, _)| label.to_string())
            .collect()
    };
    if !menu_labels.is_empty() {
        let mut grouped = Vec::new();
        for (i, title) in menu_labels.into_iter().enumerate() {
            let (group, glyph, hint) = if note.paste.is_some() {
                ("Paste as", "Clipboard", "")
            } else if note.mention().is_some() {
                let (page, v) = &note.refs.hits[i];
                if *page {
                    ("Pages", "FileText", "")
                } else if v["id"].is_null() {
                    ("Creators", "User", "")
                } else {
                    ("Bookmarks", "Bookmark", "")
                }
            } else {
                let (label, syntax) = commands[i];
                match label {
                    "Mention" | "Compact" | "Full" => ("Suggested", "Bookmark", ""),
                    "Page" => ("Suggested", "FileText", ""),
                    _ => (
                        "Basic blocks",
                        match label {
                            "Heading 1" => "Heading1",
                            "Heading 2" => "Heading2",
                            "Heading 3" => "Heading3",
                            "Text" => "Type",
                            "Bulleted list" => "List",
                            "Numbered list" => "ListOrdered",
                            "To-do list" => "ListTodo",
                            "Quote" => "Quote",
                            "Divider" => "Minus",
                            _ => "Code",
                        },
                        if label == "To-do list" {
                            "[]"
                        } else {
                            syntax.trim()
                        },
                    ),
                }
            };
            grouped.push((group, glyph, hint, title));
        }
        let groups = 1 + grouped
            .windows(2)
            .filter(|pair| pair[0].0 != pair[1].0)
            .count();
        let h = (grouped.len() as f32 * 32. + groups as f32 * 24. + 8.).min(248.);
        let mut menu = col()
            .w(288.)
            .h(h)
            .scroll(Default::default())
            .padding(4.)
            .radius(12.)
            .border(1., kit.c.layer_03)
            .fill(kit.c.layer_02);
        let mut last = "";
        for (i, (group, glyph, hint, title)) in grouped.into_iter().enumerate() {
            if last != group {
                menu = menu.child(
                    rune::row().h(24.).px(8.).items_center().child(
                        rune::text(group)
                            .font(TextStyle::new(12., 500.))
                            .color(kit.c.text_faint),
                    ),
                );
                last = group;
            }
            let key = format!("note-command-{i}");
            let row = rune::row()
                .h(32.)
                .gap(8.)
                .px(8.)
                .items_center()
                .radius(6.)
                .role("option")
                .key(key)
                .label(title.clone())
                .child(icon(glyph))
                .child(
                    rune::text(title)
                        .grow(1.)
                        .truncate()
                        .font(TextStyle::new(14., 400.))
                        .color(kit.c.text_base),
                )
                .child(
                    rune::text(hint)
                        .font(TextStyle::new(12., 400.))
                        .color(kit.c.text_faint),
                );
            let row = if i == note.choice {
                row.fill(kit.c.layer_03)
            } else {
                row
            };
            menu = menu.child(row.on_press(move |s: &mut S| {
                let n = get(s);
                if n.paste.is_some() {
                    n.paste_as(i)
                } else if n.mention().is_some() {
                    n.pick(i)
                } else if let Some((_, syntax)) = n.commands().get(i) {
                    n.command(syntax)
                }
            }));
        }
        body = body.line_widget(
            note.body.range().1,
            h,
            rune::row()
                .items_start()
                .child(menu.role("listbox").label("Choices")),
        );
    }
    let mut content = col().w_full().gap(14.0).hover_group_pointer();
    let icon_label = if note.icon.is_empty() {
        "Add icon"
    } else {
        &note.icon
    };
    let icon_button = rune::text(icon_label.to_owned())
        .font(TextStyle::new(
            if note.icon.is_empty() { 14. } else { 56. },
            400.,
        ))
        .color(kit.c.text_faint)
        .on_press(move |s: &mut S| {
            let n = get(s);
            n.icons_open = !n.icons_open;
        })
        .self_start()
        .key("page-icon");
    content = content.child(if note.icon.is_empty() {
        icon_button
            .absolute(0., -26.)
            .group_opacity(if note.icons_open { 1. } else { 0. }, 1.)
    } else {
        icon_button
    });
    if note.icons_open {
        let mut icons = rune::row().flex_wrap().gap(4.);
        for icon in "📄 📝 📌 📎 📚 📖 🔖 🗂️ 🗒️ 📅 ✅ ⭐ 💡 🔥 🚀 🎯 🧠 💬 ❤️ 🎨 🎵 🎬 📷 🌱 🌍 🏠 💼 💰 📈 🛠️ ⚙️ 🧪 🔬 🎓 ✏️ 🍳 ✈️ 🏃 🎮 🐛".split_whitespace().chain((!note.icon.is_empty()).then_some("")){
            icons = icons.child(
                Button::new(if icon.is_empty() { "Remove" } else { icon })
                    .variant(ButtonVariant::Ghost)
                    .on_press(move |s: &mut S| get(s).choose_icon(icon))
                    .build(&kit),
            );
        }
        content = content.child(icons);
    }
    content = content
        .child(
            rune::text_input(&note.title, TextStyle::new(40., 700.).lh(46.))
                .w_full()
                .min_h(49.)
                .return_inserts_newline(false)
                .max_len(500)
                .color(kit.c.text_base)
                .label("Page title")
                .placeholder("Untitled", kit.c.text_faint)
                .on_submit(|_: &mut S, tx| tx.focus("note-content", false))
                .on_key_preview(move |s: &mut S, e, tx| {
                    let title = &get(s).title;
                    if e.key == rune::Key::Down && title.focus == title.text.len() {
                        tx.focus("note-content", false);
                        return true;
                    }
                    false
                })
                .on_edit(move |s: &mut S| &mut get(s).title)
                .on_input_change(move |s: &mut S, _| {
                    let n = get(s);
                    if n.title.text.contains('\n') {
                        n.title.text = n.title.text.replace('\n', " ");
                    }
                    save::schedule(&n.url, "title", &n.title.text, &n.base_title);
                    n.base_title.clone_from(&n.title.text);
                })
                .key("note-title"),
        )
        .child(body);
    if let Some(error) = &note.error {
        content = content.child(rune::text(error.clone()));
    }
    if !note.backlinks.is_empty() {
        let mut linked = col()
            .pt(48.)
            .gap(4.)
            .child(rune::text("Linked from").color(kit.c.text_faint));
        for page in &note.backlinks {
            let Some(id) = page["id"].as_str().map(str::to_owned) else {
                continue;
            };
            linked = linked.child(
                Button::new(label(page))
                    .variant(ButtonVariant::Ghost)
                    .on_press(move |s: &mut S| open(s, true, &id))
                    .build(&kit)
                    .self_start(),
            );
        }
        content = content.child(linked);
    }
    if let Some(error) = save::error(&note.url) {
        content = content.child(rune::text(error));
    }
    col()
        .w_full()
        .h_full()
        .scroll(Default::default())
        .items_center()
        .px(if compact { 24. } else { 48. })
        .pt(if compact { 56. } else { 64. })
        .pb(128.)
        .child(content.max_w(624.0))
}
