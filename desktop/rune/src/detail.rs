use super::*;
use std::sync::mpsc;

pub struct Writes {
    input: mpsc::Sender<(String, Url, Value)>,
    pub results: mpsc::Receiver<Result<(Value, bool), (String, Value, String)>>,
    worker: std::thread::JoinHandle<()>,
}
impl Writes {
    pub fn new(wake: rune::Waker) -> Self {
        let (input, requests) = mpsc::channel::<(String, Url, Value)>();
        let (output, results) = mpsc::channel();
        let worker = std::thread::spawn(move || {
            for (id, url, patch) in requests {
                let result = ureq::patch(url.as_str())
                    .config()
                    .timeout_global(Some(std::time::Duration::from_secs(15)))
                    .build()
                    .send_json(&patch)
                    .and_then(|mut response| response.body_mut().read_json())
                    .map(|value| (value, patch.get("note").is_some()))
                    .map_err(|e| (id, patch, e.to_string()));
                if output.send(result).is_err() {
                    break;
                }
                wake();
            }
        });
        Self {
            input,
            results,
            worker,
        }
    }
    pub fn send(&self, id: &str, url: Url, patch: Value) {
        let _ = self.input.send((id.to_owned(), url, patch));
    }
    pub fn finish(self) {
        drop(self.input);
        let _ = self.worker.join();
    }
}

fn header_action(icon: El, key: &str, label: &str, size: f32) -> El {
    el().size(size, size)
        .center()
        .radius(size / 2.)
        .hover_fill(tok::theme(true).card_border)
        .focus_ring(1., 0., tok::theme(true).text_secondary)
        .key(key.to_owned())
        .focusable(true)
        .label(label.to_owned())
        .help(label)
        .child(icon)
}

pub enum Status {
    Refreshing,
    RefreshFailed(String),
    Loading,
    Ready,
    Failed,
    Removed,
}

pub enum Error {
    Removed,
    Failed,
    Refresh(String),
}

pub fn refresh((mut url, replies): (Url, bool)) -> Result<Value, Error> {
    url.set_query(Some("format=native"));
    let mut endpoint = url.clone();
    endpoint.path_segments_mut().unwrap().push("refresh");
    let post = add::post_json((endpoint, serde_json::json!({ "replies": replies })))
        .map_err(Error::Refresh)?;
    if post.get("ui").is_none() && post["html"].is_string() {
        return fetch(url);
    }
    Ok(post)
}

pub fn fetch(url: Url) -> Result<Value, Error> {
    ureq::get(url.as_str())
        .call()
        .map_err(|e| match e {
            ureq::Error::StatusCode(404) => Error::Removed,
            _ => Error::Failed,
        })?
        .body_mut()
        .with_config()
        .limit(32 << 20)
        .read_json()
        .map_err(|_| Error::Failed)
}

pub fn view(s: &State, width: f32, compact: bool) -> El {
    let action = |icon, key: &str, label: &str| {
        header_action(icon, key, label, if compact { 32. } else { 28. })
    };
    let t = tok::theme(true);
    let mut bar = row().w_full().h(48.).px(16.).gap(6.).items_center().child(
        action(icons::icon(s, "ChevronsRight"), "detail-close", "Close")
            .on_press(State::close_detail),
    );
    let mut pane = col()
        .key("post-detail")
        .label("Post")
        .w(width)
        .h_full()
        .pl(1.)
        .border_sides([0., 0., 0., 1.], t.card_border)
        .fill(rune::color::hex("#202020").unwrap());
    let retry = || {
        let (id, Status::Failed) = s.post_route.as_ref()? else {
            return None;
        };
        let id = id.clone();
        Some(
            row()
                .key("detail-retry")
                .role("button")
                .label("Retry")
                .focusable(true)
                .h(28.)
                .px(8.)
                .gap(6.)
                .items_center()
                .radius(6.)
                .child(icons::icon(s, "TriangleAlert"))
                .child(
                    text("Retry")
                        .font(tok::type_::LABEL)
                        .color(t.text_secondary),
                )
                .on_press(move |s: &mut State| s.open(&id)),
        )
    };
    let failure = match &s.post_route {
        Some((_, Status::RefreshFailed(message))) => Some(
            el().w_full().px(16.).py(8.).role("alert")
                .child(text(message.clone()).font(tok::type_::LABEL).color(t.text)),
        ),
        _ => None,
    };
    let Some(v) = &s.detail else {
        if let Some(retry) = retry() {
            bar = bar.child(retry);
        }
        let pane = pane.child(bar.border_sides([0., 0., 1., 0.], t.card_border)).children(failure);
        return if matches!(s.post_route, Some((_, Status::Removed))) {
            pane.child(
                el().padding(24.)
                    .child(text("This post was removed with its account.").color(t.text_secondary)),
            )
        } else {
            pane
        };
    };
    let url = field(v, "url").to_owned();
    let original = s
        .base
        .join(&url)
        .map(String::from)
        .unwrap_or_else(|_| url.clone());
    bar = bar.child(icons::scope(s, field(v, "plugin")));
    let mut seen = std::collections::HashSet::new();
    let mut collections = row().min_w(0.).shrink().gap(6.).items_center();
    for collection in v["memberships"]
        .as_array()
        .or_else(|| v["collections"].as_array())
        .into_iter()
        .flatten()
        .filter_map(|m| m.as_str().or_else(|| m["collection"].as_str()))
        .filter(|name| !name.is_empty() && seen.insert(*name))
    {
        collections = collections.child(
            row()
                .px(11.)
                .h(28.)
                .min_w(0.)
                .shrink()
                .items_center()
                .radius(14.)
                .fill(t.bg)
                .border(1., t.card_border)
                .child(
                    text(collection.to_owned())
                        .truncate()
                        .font(rune::TextStyle::new(13., 500.))
                        .color(t.text_secondary),
                ),
        );
    }
    if !seen.is_empty() {
        bar = bar.child(collections);
    }
    bar = bar.child(el().grow(1.));
    let mut actions = row().gap(4.).items_center();
    if let Some(retry) = retry() {
        actions = actions.child(retry);
    }
    if v["partial"] == true
        && let Some(plugin) = s
            .plugins
            .as_array()
            .into_iter()
            .flatten()
            .find(|p| p["id"] == v["plugin"] && p["canFetch"] == true)
    {
        let id = field(v, "id").to_owned();
        let refreshing =
            matches!(&s.post_route, Some((active, Status::Refreshing)) if active == &id);
        let mut label = String::from("Load full post");
        if let Some(parts) = plugin["full"].as_array() {
            let parts = parts.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", ");
            if !parts.is_empty() {
                label.push_str(": ");
                label.push_str(&parts);
            }
        }
        let mut icon = icons::icon(s, "RefreshCw");
        if refreshing {
            icon = icon
                .key("refreshing-icon")
                .looping(rune::LoopSpec::rotation(1.));
        }
        actions = actions.child(
            action(icon, "detail-refresh", &label)
                .disabled(refreshing)
                .on_press(move |s: &mut State| {
                    s.act(
                        &id,
                        cards::Action {
                            kind: "refresh".into(),
                            url: None,
                            index: None,
                            trigger: None,
                        },
                    );
                }),
        );
    }
    actions = actions
        .child(
            action(
                icons::icon(s, "ArrowUpRight"),
                "detail-open",
                "Open original",
            )
            .role("link")
            .on_press_tx(move |_: &mut State, tx| {
                let _ = tx.open_url(&original);
            }),
        )
        .child(
            action(
                icons::icon(
                    s,
                    if s.link_copied_until.is_some() {
                        "Check"
                    } else {
                        "Link"
                    },
                ),
                "detail-copy",
                if s.link_copied_until.is_some() { "Link copied" } else { "Copy link" },
            )
            .on_press_tx(move |s: &mut State, tx| {
                tx.copy(url.clone());
                let delay = std::time::Duration::from_millis(1500);
                s.link_copied_until = Some(std::time::Instant::now() + delay);
                tx.wake_after(delay);
            }),
        );
    bar = bar.child(actions);
    let content_width = (width - 1.).min(960.);
    let side_properties = width - 1. >= 896.;
    let w = (content_width
        - if side_properties {
            64. + 48. + 240.
        } else {
            48.
        })
    .max(1.);
    let hint = |s: &str| {
        text(s.to_owned())
            .font(tok::type_::LABEL)
            .color(t.text_secondary)
    };
    let mut tags = row().gap(6.).items_center();
    for tag in v["tags"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        let name = tag.to_string();
        tags = tags.child(
            row()
                .px(8.)
                .h(24.)
                .items_center()
                .radius(12.)
                .border(1., t.card_border)
                .label(format!("Remove tag {name}"))
                .child(hint(tag))
                .child(hint(" ×"))
                .on_press(move |s: &mut State| {
                    s.patch_post(serde_json::json!({"removeTags":[name]}))
                }),
        );
    }
    tags = tags.child(
        text_input(&s.post_tags, tok::type_::BODY)
            .key("detail-tag-input")
            .w(120.)
            .h(28.)
            .label("Add tag")
            .placeholder("+ Add tag", t.text_secondary)
            .color(t.text)
            .on_edit(|s: &mut State| &mut s.post_tags)
            .on_submit(|s: &mut State, _| {
                let tag = s.post_tags.text.trim().to_owned();
                if !tag.is_empty() {
                    s.patch_post(serde_json::json!({"addTags":[tag]}));
                    s.post_tags = TextEdit::new("");
                }
            }),
    );
    let note = text_input(&s.post_note, tok::type_::BODY)
        .key("detail-note")
        .w_full()
        .min_h(84.)
        .px(12.)
        .py(6.)
        .radius(8.)
        .border(1., t.card_border)
        .fill(rune::color::hex("#262626").unwrap())
        .return_inserts_newline(true)
        .label("Note")
        .placeholder("Add a note", t.text_secondary)
        .color(t.text)
        .on_edit(|s: &mut State| &mut s.post_note)
        .on_input_change(|s: &mut State, _| s.post_note_dirty = true)
        .on_submit(|s: &mut State, _| s.save_post_note())
        .on_focus_change(|s: &mut State, focused, _| {
            if !focused {
                s.save_post_note();
            }
        });
    let references = s.referenced_in
        .as_array()
        .filter(|pages| !pages.is_empty())
        .map(|pages| {
            let mut links = col().gap(4.).child(hint("Referenced in"));
            for page in pages {
                let id = field(page, "id").to_owned();
                let title = field(page, "title");
                let title = if title.is_empty() { "Untitled" } else { title };
                let icon = page["icon"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map(text)
                    .unwrap_or_else(|| {
                        icons::icon(
                            s,
                            if field(page, "kind") == "folder" {
                                "Folder"
                            } else {
                                "FileText"
                            },
                        )
                    });
                links = links.child(
                    row()
                        .h(32.)
                        .gap(8.)
                        .items_center()
                        .role("button")
                        .focusable(true)
                        .label(title.to_owned())
                        .child(icon)
                        .child(text(title).truncate())
                        .on_press(move |s: &mut State| notes::navigation::open(s, &id)),
                );
            }
            links
        });
    let properties = col()
        .gap(24.)
        .child(col().gap(8.).child(hint("Tags")).child(tags))
        .child(col().gap(8.).child(hint("Note")).child(note))
        .children(references)
        .child(hint(&format!(
            "Saved {}",
            library::date(field(v, "savedAt"))
        )));
    let post = col().w(w).child(item(s, v, w)).children(s.pdf.view(w));
    let content = if side_properties {
        row()
            .padding(32.)
            .gap(48.)
            .items_start()
            .child(post)
            .child(properties.w(240.).pt(4.))
    } else {
        col().padding(24.).gap(32.).child(post).child(
            properties
                .w_full()
                .pt(24.)
                .border_sides([1., 0., 0., 0.], t.card_border),
        )
    }
    .w(content_width);
    pane = pane
        .child(bar.border_sides([0., 0., 1., 0.], t.card_border))
        .children(failure)
        .child(
            col()
                .key(format!("detail-scroll-{}", field(v, "id")))
                .grow(1.)
                .shrink()
                .w_full()
                .scroll(ScrollSpec {
                    stick_bottom: false,
                })
                .child(row().w_full().justify_center().child(content)),
        );
    if s.mode == Mode::Table {
        pane = pane
            .transition(rune::Transition::asymmetric(
                rune::Transition::move_edge(rune::Edge::Trailing),
                rune::Transition::identity(),
            ))
            .transition_motion(
                rune::Curve::tween(0.15, rune::Easing::cubic(0.23, 1., 0.32, 1.)),
                rune::Anim::INSTANT,
            );
    }
    pane
}
