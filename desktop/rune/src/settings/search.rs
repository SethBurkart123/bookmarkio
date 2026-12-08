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

pub(super) fn search(s: &Settings) -> El {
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
            out = out.child(toggle(field(e, "name"), on, "PUT", "api/search".into(), change));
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
                    out = out.child(models(s));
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

fn models(s: &Settings) -> El {
    let data = &s.data.search["semantic"];
    let models = values(&data["models"]);
    let active = models.iter().find(|m| enabled(m, "active")).map(|m| field(m, "name")).unwrap_or("Choose a model");
    let mut page = section("Models").child(entry("Search model", menu(s, "models", active)));
    let next = &data["next"];
    if !next.is_null() {
        let id = field(next, "id");
        let status = if let Some(e) = next["error"].as_str() {
            e.into()
        } else if !next["download"].is_null() {
            format!("Downloading · {} MB", next["download"]["loaded"].as_u64().unwrap_or(0) / 1_000_000)
        } else {
            "Preparing index…".into()
        };
        page = page.child(entry(&status, action("Cancel", "DELETE", "api/search/models".into(), json!({"id":id}))));
    }
    if s.menu == "models" {
        page = page.child(
            text_input(&s.input, tok::type_::BODY)
                .key("settings-model-id")
                .h(36.)
                .px(8.)
                .color(tok::theme(true).text)
                .label("Search or enter Hugging Face model ID")
                .placeholder("Search or enter Hugging Face model ID", tok::theme(true).text_secondary)
                .on_edit(|s: &mut State| &mut s.settings.input),
        );
        let filter = s.input.text.trim().to_lowercase();
        for m in models
            .iter()
            .filter(|m| format!("{} {}", field(m, "id"), field(m, "name")).to_lowercase().contains(&filter))
        {
            let body = json!({"id":m["id"]});
            let controls = if enabled(m, "active") {
                heading("Active")
            } else if enabled(m, "installed") {
                row().child(action("Use", "POST", "api/search/models".into(), body.clone())).child(confirm(
                    s,
                    "Remove",
                    "api/search/models".into(),
                    body,
                ))
            } else {
                action("Download", "POST", "api/search/models".into(), body)
            };
            page = page.child(entry(field(m, "name"), controls));
        }
        if s.input.text.trim().contains('/') && !models.iter().any(|m| field(m, "id") == s.input.text.trim()) {
            page = page.child(action(
                "Download model",
                "POST",
                "api/search/models".into(),
                json!({"id":s.input.text.trim()}),
            ));
        }
    }
    page
}
