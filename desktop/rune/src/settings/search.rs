use super::*;

pub(super) fn engine_change(search: &Value, e: &Value, reranker: bool) -> (bool, Value) {
    let id = field(e, "id");
    let on = if !reranker { enabled(e, "enabled") } else { search["reranker"] == id };
    let change = if !reranker {
        let mut engines: Vec<_> = values(&search["engines"])
            .iter()
            .filter(|v| enabled(v, "enabled") && v["id"] != id)
            .map(|v| v["id"].clone())
            .collect();
        if !on {
            engines.push(e["id"].clone());
        }
        json!({"engines":engines})
    } else {
        json!({"reranker":if on {Value::Null}else{e["id"].clone()}})
    };
    (on, change)
}

pub(super) fn search(state: &State, overlay: &mut Vec<El>) -> El {
    let s = &state.settings;
    let search = &s.data.search;
    let mut out = col().gap(5.);
    for (group, key) in [("Search engines", "engines"), ("Reranker", "rerankers")] {
        if s.page == "search" {
            out = out.child(section(group));
        }
        for e in values(&search[key]) {
            let id = field(e, "id");
            if s.page != "search" && s.page != id {
                continue;
            }
            let (on, change) = engine_change(search, e, key == "rerankers");
            if s.page == "search" {
                out = out.child(toggle(field(e, "name"), on, "PUT", "api/search".into(), change));
            }
            if s.page == "search" && key == "engines" && on {
                let weight = e["weight"].as_f64().unwrap_or(1.);
                let knob = format!("weight-{id}");
                let mut value = button(&weight.to_string(), false, {
                    let knob = knob.clone();
                    move |s| {
                        s.settings.menu = knob.clone();
                        s.settings.input = TextEdit::new(&weight.to_string());
                    }
                });
                if s.menu == knob {
                    let id = id.to_string();
                    value = text_input(&s.input, tok::type_::BODY)
                        .w(78.)
                        .h(32.)
                        .label("Search weight")
                        .color(tok::theme(true).text)
                        .on_edit(|s: &mut State| &mut s.settings.input)
                        .on_submit(move |s: &mut State, _| {
                            if let Ok(n) = s.settings.input.text.parse::<f64>() {
                                if (0.0..=10.0).contains(&n) {
                                    send(s, "PUT", "api/search", json!({"weights":{id.clone():n}}));
                                }
                            }
                        });
                }
                out = out.child(entry("Weight", value));
            }
            if s.page == id {
                if id == "semantic" {
                    out = out.child(models(state, e, overlay));
                }
                if key == "engines" {
                    if let Some(done) = e["progress"]["done"].as_u64() {
                        out = out.child(heading(&format!(
                            "Indexed {done} of {}",
                            e["progress"]["total"].as_u64().unwrap_or(0)
                        )));
                    }
                    if let Some(error) = e["error"].as_str() {
                        out = out.child(heading(error));
                    }
                    if on {
                        out = out.child(if e["progress"].is_object() {
                            action("Stop indexing", "POST", "api/search/cancel".into(), json!({"engine":id}))
                        } else {
                            action("Rebuild index", "POST", "api/search/reindex".into(), json!({"engine":id}))
                        });
                    }
                }
                out = out.child(fields(s, e));
            }
        }
    }
    out
}

fn models(state: &State, engine: &Value, overlay: &mut Vec<El>) -> El {
    let s = &state.settings;
    use rune_kit::{Combobox, ComboboxOption};
    let data = &s.data.search["semantic"];
    let models = values(&data["models"]);
    let active = models.iter().find(|m| enabled(m, "active"));
    let selected =
        if s.model_choice.is_empty() { active.map(|m| field(m, "id")).unwrap_or("") } else { &s.model_choice };
    let selected_model = models.iter().find(|m| field(m, "id") == selected);
    let query = s.model_picker.search().text.trim();
    let filter = query.to_lowercase();
    let mut options: Vec<_> = models
        .iter()
        .filter(|m| format!("{} {}", field(m, "name"), field(m, "id")).to_lowercase().contains(&filter))
        .map(|m| {
            let status = if enabled(m, "active") {
                "Active"
            } else if enabled(m, "installed") {
                "Installed"
            } else {
                ""
            };
            ComboboxOption::new(field(m, "id"), field(m, "name")).detail(status)
        })
        .collect();
    if selected_model.is_none() && !selected.is_empty() && selected.to_lowercase().contains(&filter) {
        options.push(ComboboxOption::new(selected, selected));
    }
    if !query.is_empty() && !options.iter().any(|option| option.id == query) {
        options.push(ComboboxOption::new(query, format!("Use model ID “{query}”")));
    }
    let next = &data["next"];
    let picker =
        Combobox::new("settings-model", &s.model_picker, &options, |s: &mut State| &mut s.settings.model_picker)
            .trigger(
                row()
                    .w_full()
                    .h(36.)
                    .items_center()
                    .px(10.)
                    .gap(8.)
                    .radius(8.)
                    .border(1., rune::color::hex("#393939").unwrap())
                    .child(icons::icon(state, "Box"))
                    .child(
                        text(selected_model.map(|m| field(m, "name")).unwrap_or(selected).to_owned())
                            .font(tok::type_::BODY)
                            .color(tok::theme(true).text)
                            .grow(1.)
                            .shrink()
                            .truncate(),
                    )
                    .child(icons::icon(state, "ChevronDown")),
            )
            .label("Search model")
            .placeholder("Choose a model")
            .search_placeholder("Search or enter a Hugging Face model ID")
            .current(Some(selected))
            .current_label(Some(selected_model.map(|m| field(m, "name")).unwrap_or(selected)))
            .external_filter(true)
            .fill()
            .match_trigger_width()
            .disabled(s.busy || !next.is_null())
            .on_choose(|s, id, _| {
                s.settings.model_choice = id.to_owned();
                s.settings.error.clear();
            })
            .build(&Kit::neutral(true), overlay);
    let mut box_ = col()
        .padding(12.)
        .gap(8.)
        .radius(12.)
        .border(1., rune::color::hex("#343434").unwrap())
        .fill(tok::theme(true).card)
        .child(picker);
    if next.is_null() && !selected.is_empty() {
        let mut line = row()
            .w_full()
            .items_center()
            .gap(6.)
            .flex_wrap()
            .child(heading(selected).min_w(0.).grow(1.).shrink().truncate());
        if let Some(m) = selected_model {
            let mut modes = row()
                .gap(3.)
                .label(if enabled(m, "media") { "Text, images and video" } else { "Text" })
                .child(icons::icon(state, "Type"));
            if enabled(m, "media") {
                modes = modes.child(icons::icon(state, "Image")).child(icons::icon(state, "Film"));
            }
            line = line.child(modes);
            if let Some(bytes) = m["bytes"].as_u64() {
                line = line.child(heading(&storage::bytes(bytes)));
            }
        }
        let id = json!({"id":selected});
        if selected_model.is_some_and(|m| enabled(m, "active")) {
            line = line.child(
                row()
                    .items_center()
                    .px(6.)
                    .py(3.)
                    .gap(4.)
                    .radius(6.)
                    .border(1., rune::color::hex("#383838").unwrap())
                    .child(el().size(5., 5.).radius(3.).fill(rune::color::hex("#579fff").unwrap()))
                    .child(heading("Active")),
            );
        } else {
            let installed = selected_model.is_some_and(|m| enabled(m, "installed"));
            line = line.child(action(
                if installed { "Use" } else { "Download" },
                "POST",
                "api/search/models".into(),
                id.clone(),
            ));
            if installed {
                line = line.child(confirm(s, "Remove", "api/search/models".into(), id));
            }
        }
        box_ = box_.child(line);
    } else if !next.is_null() {
        let id = json!({"id":next["id"]});
        let name = models.iter().find(|m| m["id"] == next["id"]).map(|m| field(m, "name")).unwrap_or(field(next, "id"));
        let mut line = row().w_full().items_center().gap(8.).child(
            text(name.to_owned()).grow(1.).shrink().truncate().font(tok::type_::BODY).color(tok::theme(true).text),
        );
        if next["error"].is_string() {
            line = line.child(action("Retry", "POST", "api/search/models".into(), id.clone()));
        } else {
            let download = &next["download"];
            let progress = if download.is_object() { download } else { &engine["progress"] };
            let done = progress[if download.is_object() { "loaded" } else { "done" }].as_u64();
            let total = progress["total"].as_u64();
            let fraction = done.zip(total).filter(|&(_, n)| n > 0).map(|(d, n)| (d as f32 / n as f32).min(1.));
            line = line
                .child(rune_kit::Progress::new(fraction).label("Model preparation").build(&Kit::neutral(true)).w(68.));
            if let Some((done, total)) = done.zip(total) {
                let count = |n| if download.is_object() { storage::bytes(n) } else { n.to_string() };
                line = line.child(heading(&format!("{} of {}", count(done), count(total))));
            }
        }
        box_ = box_.child(line.child(action("Cancel", "DELETE", "api/search/models".into(), id)));
        if let Some(message) = next["error"].as_str() {
            box_ =
                box_.child(text(message.to_owned()).wrap().role("alert").color(rune::color::hex("#ff6467").unwrap()));
        }
    }
    col().gap(8.).child(heading("Models")).child(box_)
}
