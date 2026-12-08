use super::*;

pub(super) fn media(s: &Settings, policy: &Value, account: Option<&str>) -> El {
    let mut out = col()
        .w_full()
        .gap(1.)
        .radius(12.)
        .clip_rounded(12.)
        .border(1., rune::color::hex("#343434").unwrap())
        .fill(rune::color::hex("#343434").unwrap());
    for (key, label) in
        [("enabled", "Save media"), ("images", "Images"), ("videos", "Videos"), ("other", "Other files")]
    {
        let on = enabled(policy, key);
        let mut next = policy.clone();
        next[key] = json!(!on);
        let control = match account {
            Some(id) => toggle(label, on, "PATCH", format!("api/accounts/{id}"), json!({"media":next})),
            None => toggle(label, on, "PUT", "api/media/policy".into(), next),
        };
        out = out.child(
            control
                .h(48.)
                .radius(0.)
                .pl(if key == "enabled" { 16. } else { 40. })
                .disabled(key != "enabled" && !enabled(policy, "enabled")),
        );
    }
    let key = format!("max-mb-{}", account.unwrap_or("storage"));
    let mut limit = button(&policy["maxMb"].as_u64().unwrap_or_default().to_string(), false, {
        let key = key.clone();
        let value = policy["maxMb"].as_u64().unwrap_or_default().to_string();
        move |s| {
            s.settings.menu = key.clone();
            s.settings.input = TextEdit::new(&value);
        }
    });
    limit = limit
        .w(64.)
        .h(28.)
        .radius(7.)
        .border(1., rune::color::hex("#383838").unwrap())
        .key(&key)
        .label("Maximum file size in MB");
    if s.menu == key {
        let account = account.map(String::from);
        let policy = policy.clone();
        limit = text_input(&s.input, tok::type_::BODY)
            .w(84.)
            .h(30.)
            .key(&key)
            .label("Maximum file size in MB")
            .color(tok::theme(true).text)
            .on_edit(|s: &mut State| &mut s.settings.input)
            .on_submit(move |s: &mut State, _| {
                let Ok(n) = s.settings.input.text.parse::<u64>() else { return };
                if n == 0 {
                    return;
                }
                let mut p = policy.clone();
                p["maxMb"] = json!(n);
                if let Some(id) = &account {
                    send(s, "PATCH", &format!("api/accounts/{id}"), json!({"media":p}));
                } else {
                    send(s, "PUT", "api/media/policy", p);
                }
            });
    }
    out = out.child(
        entry("Skip files larger than", row().items_center().gap(6.).child(limit).child(heading("MB")))
            .h(48.)
            .radius(0.)
            .pl(40.)
            .disabled(!enabled(policy, "enabled")),
    );
    col().gap(8.).child(row().h(28.).items_center().pl(4.).child(heading("Media"))).child(out)
}
pub(crate) fn bytes(n: u64) -> String {
    let mut v = n as f64;
    for unit in ["B", "KB", "MB", "GB"] {
        if v < 1024. || unit == "GB" {
            return format!("{} {unit}", if v >= 10. || unit == "B" { format!("{v:.0}") } else { format!("{v:.1}") });
        }
        v /= 1024.;
    }
    unreachable!()
}

pub(super) fn storage(s: &Settings) -> El {
    if s.stopped {
        return heading("Server stopped. You can close this window.");
    }
    let mut pane = col().gap(32.).child(media(s, &s.data.policy, None));
    if let Some(usage) = s.data.usage["accounts"].as_object().filter(|u| !u.is_empty()) {
        let mut header = row().items_center().justify_between().child(section("Disk usage"));
        if usage.values().filter(|n| n.as_u64().unwrap_or_default() > 0).count() > 1 {
            header = header.child(confirm(s, "Delete all", "api/media".into(), Value::Null));
        }
        pane = pane.child(header);
        for (id, n) in usage {
            let size = n.as_u64().unwrap_or_default();
            if size == 0 {
                continue;
            }
            let label = values(&s.data.accounts)
                .iter()
                .find(|a| a["id"] == *id)
                .and_then(|a| a["label"].as_str())
                .unwrap_or(id);
            let query = url::form_urlencoded::Serializer::new(String::new()).append_pair("account", id).finish();
            pane = pane.child(entry(
                &format!("{label} · {}", bytes(size)),
                confirm(s, "Delete media", format!("api/media?{query}"), Value::Null),
            ));
        }
    }
    pane.child(if s.confirm == "stop-server" {
        action("Confirm stop server", "POST", "api/shutdown".into(), json!({}))
    } else {
        button("Stop server", false, |s| s.settings.confirm = "stop-server".into())
    })
}

pub(super) fn sources(s: &Settings) -> El {
    let list = values(&s.data.sources);
    let mut entries = std::collections::BTreeMap::new();
    for source in list {
        for plugin in values(&source["plugins"]) {
            let id = field(plugin, "id");
            let status = field(plugin, "state");
            if status != "shadowed" && !(status == "available" && entries.contains_key(id)) {
                entries.insert(id, (plugin, source));
            }
        }
    }
    let mut items: Vec<_> =
        entries.into_values().filter(|(p, _)| (p["kind"] == "search") == (s.page == "add-search")).collect();
    items.sort_by_key(|(p, _)| field(p, "name").to_lowercase());
    let query = s.catalog_query.text.to_lowercase();
    let mut out = col().w_full().gap(8.).child(
        text_input(&s.catalog_query, tok::type_::BODY)
            .h(34.)
            .px(8.)
            .key("settings-catalog-filter")
            .label("Filter plugins")
            .placeholder("Filter plugins", tok::theme(true).text_secondary)
            .color(tok::theme(true).text)
            .on_edit(|s: &mut State| &mut s.settings.catalog_query),
    );
    for (p, source) in items {
        let id = field(p, "id");
        let name = field(p, "name");
        let location = field(source, "location");
        let loaded = values(&s.data.plugins).iter().find(|v| v["id"] == id);
        if loaded.is_some_and(|v| v["available"] == false)
            || !format!("{name} {}", field(p, "description")).to_lowercase().contains(&query)
        {
            continue;
        }
        let control = match field(p, "state") {
            state @ ("available" | "update") => action(
                if state == "update" { "Update" } else { "Install" },
                "POST",
                "api/plugins/install".into(),
                json!({"location":location,"id":id}),
            )
            .key(format!("install-{id}")),
            "installed" => confirm(s, "Remove", format!("api/plugins/{id}"), Value::Null),
            _ => {
                let key = format!("catalog-{id}");
                let id = id.to_owned();
                let connect = loaded.is_some_and(|p| enabled(p, "canSync") || p["loginUrl"].is_string())
                    && !values(&s.data.accounts).iter().any(|a| a["plugin"] == id);
                let requires_signin = loaded.is_some_and(|p| p["loginUrl"].is_string());
                button(if connect { "Connect" } else { "Added" }, false, move |s| {
                    s.settings.select(&id);
                    if connect {
                        if requires_signin {
                            s.settings.menu = "signin".into();
                        } else {
                            send(s, "POST", "api/accounts", json!({"plugin": id}));
                        }
                    }
                })
                .key(key)
            }
        };
        let mut item = entry(name, control);
        if loaded.is_some() {
            let id = id.to_owned();
            item = item.key(format!("catalog-entry-{id}")).on_press(move |s: &mut State| s.settings.select(&id));
        }
        out = out.child(item);
    }
    out = out.child(section("Plugin sources"));
    if list.iter().any(|src| src["kind"] == "git") {
        out = out.child(action("Check for updates", "POST", "api/sources/refresh".into(), json!({})));
    }
    for source in list {
        let location = field(source, "location");
        let trailing = if enabled(source, "removable") {
            confirm(s, "Remove", "api/sources".into(), json!({"location":location}))
        } else {
            heading("")
        };
        out = out.child(entry(field(source, "name"), trailing));
        if let Some(error) = source["error"].as_str() {
            out = out.child(heading(error));
        }
    }
    out = out.child(
        text_input(&s.input, tok::type_::BODY)
            .key("settings-source")
            .h(36.)
            .px(8.)
            .color(tok::theme(true).text)
            .label("Plugin folder or Git URL")
            .placeholder("Folder or Git URL", tok::theme(true).text_secondary)
            .on_edit(|s: &mut State| &mut s.settings.input),
    );
    out.child(action("Add source", "POST", "api/sources".into(), json!({"location":s.input.text.trim()})))
}
