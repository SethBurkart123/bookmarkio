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
