use super::*;

pub(super) fn media(s: &Settings, policy: &Value, account: Option<&str>) -> El {
    let mut out = section("Media");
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
        out = out.child(control);
    }
    let key = format!("max-mb-{}", account.unwrap_or("storage"));
    let mut limit = button(&format!("{} MB", policy["maxMb"].as_u64().unwrap_or_default()), false, {
        let key = key.clone();
        let value = policy["maxMb"].as_u64().unwrap_or_default().to_string();
        move |s| {
            s.settings.menu = key.clone();
            s.settings.input = TextEdit::new(&value);
        }
    });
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
    out.child(entry("Maximum file size", limit))
}

pub(super) fn storage(s: &Settings) -> El {
    if s.stopped {
        return heading("Server stopped. You can close this window.");
    }
    let mut pane = media(s, &s.data.policy, None);
    if let Some(usage) = s.data.usage["accounts"].as_object().filter(|u| !u.is_empty()) {
        pane = pane.child(section("Disk usage"));
        for (id, n) in usage {
            let size = n.as_u64().unwrap_or_default() as f64 / 1_000_000.;
            let query = url::form_urlencoded::Serializer::new(String::new()).append_pair("account", id).finish();
            pane = pane.child(entry(
                &format!("{id} · {size:.1} MB"),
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
    let mut out =
        section("Sources").child(action("Check for updates", "POST", "api/sources/refresh".into(), json!({})));
    for source in values(&s.data.sources) {
        let location = field(source, "location");
        let remove = if enabled(source, "removable") {
            confirm(s, "Remove", "api/sources".into(), json!({"location":location}))
        } else {
            heading("")
        };
        out = out.child(entry(field(source, "name"), remove));
        for plugin in values(&source["plugins"]) {
            if (plugin["kind"] == "search") != (s.page == "add-search") {
                continue;
            }
            let id = field(plugin, "id");
            let control = match field(plugin, "state") {
                "available" | "update" => action(
                    if field(plugin, "state") == "update" { "Update" } else { "Install" },
                    "POST",
                    "api/plugins/install".into(),
                    json!({"location":location,"id":id}),
                ),
                "installed" => confirm(s, "Remove", format!("api/plugins/{id}"), Value::Null),
                _ => continue,
            };
            out = out.child(entry(field(plugin, "name"), control));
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
