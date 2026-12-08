use super::*;

fn action(s: &State, icon: &str, key: &str, label: &str) -> El {
    el().size(28., 28.)
        .center()
        .radius(14.)
        .key(key.to_owned())
        .label(label.to_owned())
        .child(icons::icon(s, icon))
}

pub fn view(s: &State, v: &Value, width: f32) -> El {
    let t = tok::theme(true);
    let url = field(v, "url").to_owned();
    let original = url.clone();
    let mut bar = row()
        .w_full()
        .h(48.)
        .px(16.)
        .gap(6.)
        .items_center()
        .child(action(s, "ChevronsRight", "detail-close", "Close").on_press(State::close_detail))
        .child(icons::scope(s, field(v, "plugin")));
    for c in v["collections"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|c| !c.is_empty())
    {
        bar = bar.child(
            row()
                .px(8.)
                .h(24.)
                .items_center()
                .radius(12.)
                .border(1., t.card_border)
                .child(
                    text(c.to_owned())
                        .font(tok::type_::LABEL)
                        .color(t.text_secondary),
                ),
        );
    }
    bar = bar.child(el().grow(1.));
    if v["partial"] == true
        && s.plugins
            .as_array()
            .into_iter()
            .flatten()
            .any(|p| p["id"] == v["plugin"] && p["canFetch"] == true)
    {
        let id = field(v, "id").to_owned();
        bar = bar.child(
            action(s, "RefreshCw", "detail-refresh", "Load full post").on_press(
                move |s: &mut State| {
                    s.act(
                        &id,
                        cards::Action {
                            kind: "refresh".into(),
                            url: None,
                            index: None,
                        },
                    );
                },
            ),
        );
    }
    bar = bar
        .child(
            action(s, "ArrowUpRight", "detail-open", "Open original").on_press_tx(
                move |_: &mut State, tx| {
                    let _ = tx.open_url(&original);
                },
            ),
        )
        .child(
            action(s, "Link", "detail-copy", "Copy link")
                .on_press_tx(move |_: &mut State, tx| tx.copy(url.clone())),
        );
    let w = (width - 48.).max(1.);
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
        .h(52.)
        .label("Note")
        .placeholder("Add a note…", t.text_secondary)
        .color(t.text)
        .on_edit(|s: &mut State| &mut s.post_note)
        .on_submit(|s: &mut State, _| s.save_post_note())
        .on_focus_change(|s: &mut State, focused, _| {
            if !focused {
                s.save_post_note();
            }
        });
    let content = col()
        .w_full()
        .padding(24.)
        .gap(24.)
        .child(item(s, v, w))
        .children(s.pdf.view(w))
        .child(el().w_full().h(1.).fill(t.card_border))
        .child(col().gap(8.).child(hint("Tags")).child(tags))
        .child(col().gap(8.).child(hint("Note")).child(note))
        .child(hint(&format!(
            "Saved {}",
            library::date(field(v, "savedAt"))
        )));
    let mut pane = col()
        .key("post-detail")
        .label("Post")
        .w(width)
        .h_full()
        .fill(rune::color::hex("#202020").unwrap())
        .child(bar)
        .child(el().h(1.).w_full().fill(t.card_border))
        .child(
            col()
                .key(format!("detail-scroll-{}", field(v, "id")))
                .grow(1.)
                .shrink()
                .w_full()
                .scroll(ScrollSpec {
                    stick_bottom: false,
                })
                .child(content),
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
