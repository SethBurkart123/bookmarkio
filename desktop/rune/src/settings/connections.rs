use super::*;
use std::collections::HashMap;
const OPS: [&str; 4] = ["read", "create", "edit", "delete"];

#[derive(Default)]
pub(super) struct Connections {
    pub editing: Option<String>,
    pub custom: bool,
    pub grant: Value,
    pub secret: Option<String>,
    secret_name: String,
    pending: Option<(String, String, bool)>,
}
fn preset(save: bool) -> Value {
    json!({"bookmarks":{"read":true,"create":save,"edit":false},
        "notes":{"read":true,"create":save,"edit":false,"delete":false},"admin":false})
}
fn edit(s: &mut Settings, record: &Value) {
    let grant = record.get("grant").cloned().unwrap_or_else(|| preset(false));
    s.input = TextEdit::new(field(record, "name"));
    s.connections = Connections {
        editing: Some(field(record, "id").into()),
        custom: grant != preset(false) && grant != preset(true),
        grant,
        ..Default::default()
    };
}
fn switch(label: &str, on: bool, f: impl Fn(&mut State) + 'static) -> El {
    Switch::new(on).flat().hide_label().label(label).on_toggle(f).build(&switch_theme())
}
fn scopes(s: &Settings, pages: &[Value]) -> El {
    let notes = &s.connections.grant["notes"];
    let mut out = col()
        .clip_rounded(12.)
        .w_full()
        .radius(12.)
        .border(1., rune::color::hex("#343434").unwrap())
        .fill(tok::theme(true).card);
    let mut header = row().h(36.).items_center().child(el().grow(1.));
    for title in ["Read", "Create", "Edit", "Delete"] {
        header = header.child(el().w(56.).center().child(heading(title)));
    }
    out = out.child(header);
    let mut children: HashMap<Option<&str>, Vec<&Value>> = HashMap::new();
    for p in pages {
        children.entry(p["parentId"].as_str()).or_default().push(p);
    }
    for items in children.values_mut() {
        items.sort_by(|a, b| {
            a["position"].as_f64().unwrap_or_default().total_cmp(&b["position"].as_f64().unwrap_or_default())
        });
    }
    let mut rows = vec![("All pages", None, 0, [false; 4])];
    let mut todo: Vec<_> =
        children.get(&None).into_iter().flatten().rev().map(|p| (*p, 0, OPS.map(|op| notes[op] == true))).collect();
    while let Some((p, depth, above)) = todo.pop() {
        if enabled(p, "private") {
            continue;
        }
        let id = field(p, "id");
        let title = p["title"].as_str().filter(|t| !t.is_empty()).unwrap_or("Untitled");
        rows.push((title, Some(id), depth, above));
        let inherited = std::array::from_fn(|i| above[i] || values(&notes[OPS[i]]).iter().any(|v| v == id));
        todo.extend(children.get(&Some(id)).into_iter().flatten().rev().map(|child| (*child, depth + 1, inherited)));
    }
    let height = (36. * rows.len() as f32 + 4.).min(284.);
    let mut body = col().key("connection-scope-rows").w_full().h(height).scroll(ScrollSpec { stick_bottom: false });
    for (title, id, depth, inherited) in rows {
        let mut r = row().h(36.).w_full().items_center().child(
            text(title.to_owned())
                .pl(16. + if id.is_some() { 16. * (depth + 1) as f32 } else { 0. })
                .grow(1.)
                .shrink()
                .truncate()
                .font(tok::type_::BODY)
                .color(tok::theme(true).text),
        );
        for (i, op) in OPS.into_iter().enumerate() {
            let scope = &notes[op];
            let on = id.map_or(scope == true, |id| inherited[i] || values(scope).iter().any(|v| v == id));
            let id = id.map(str::to_owned);
            let key = format!("scope-{op}-{}", id.as_deref().unwrap_or("all"));
            let control = rune_kit::Checkbox::new(on)
                .label(format!("{op} {title}"))
                .hide_label()
                .disabled(inherited[i])
                .on_toggle(move |state: &mut State| {
                    let scope = &mut state.settings.connections.grant["notes"][op];
                    *scope = if let Some(id) = &id {
                        let mut list: Vec<_> = values(scope).iter().filter(|v| *v != id).cloned().collect();
                        if !on {
                            list.push(json!(id));
                        }
                        if list.is_empty() { Value::Bool(false) } else { json!(list) }
                    } else {
                        json!(!on)
                    };
                })
                .build(&switch_theme())
                .key(key);
            r = r.child(col().w(56.).center().child(control));
        }
        body = body.child(r);
    }
    col().gap(8.).child(heading("Notes")).child(out.child(body))
}
fn editor(state: &State, _id: &str) -> El {
    let s = &state.settings;
    let edit = &s.connections;
    let mut out = col().gap(24.).child(
        text_input(&s.input, tok::type_::BODY)
            .key("connection-name")
            .autofocus()
            .border(1., rune::color::hex("#393939").unwrap())
            .radius(8.)
            .h(36.)
            .px(8.)
            .label("Connection name")
            .placeholder("Connection name", tok::theme(true).text_secondary)
            .color(tok::theme(true).text)
            .on_edit(|s: &mut State| &mut s.settings.input),
    );
    let admin = enabled(&edit.grant, "admin");
    let choices = row()
        .w_full()
        .radius(7.)
        .fill(rune::color::hex("#282828").unwrap())
        .gap(3.)
        .child(
            button("Read only", !edit.custom && edit.grant == preset(false), |s| {
                s.settings.connections.custom = false;
                s.settings.connections.grant = preset(false);
            })
            .grow(1.)
            .center(),
        )
        .child(
            button("Read and save", !edit.custom && edit.grant == preset(true), |s| {
                s.settings.connections.custom = false;
                s.settings.connections.grant = preset(true);
            })
            .grow(1.)
            .center(),
        )
        .child(
            button("Custom", edit.custom, |s| s.settings.connections.custom = true)
                .key("connection-custom")
                .grow(1.)
                .center(),
        );
    out = out.child(choices.disabled(admin).opacity(if admin { 0.5 } else { 1. }));
    if edit.custom && !admin {
        let mut bookmark_rows = Vec::new();
        for (key, label) in [("read", "Read"), ("create", "Save new"), ("edit", "Edit tags and notes")] {
            let on = enabled(&edit.grant["bookmarks"], key);
            bookmark_rows.push(entry(
                label,
                switch(label, on, move |s| s.settings.connections.grant["bookmarks"][key] = json!(!on)),
            ));
        }
        out = out.child(accounts::group("Bookmarks", bookmark_rows)).child(scopes(s, values(&state.pages)));
    }

    out = out.child(accounts::group(
        "Admin",
        vec![entry(
            "Everything, plugin code included",
            switch("Everything, plugin code included", admin, move |s| {
                s.settings.connections.grant["admin"] = json!(!admin)
            })
            .key("connection-admin"),
        )],
    ));
    if admin {
        out = out
            .child(heading("Admin can write plugins, use signed-in browsers and read private notes and local files."));
    }
    out
}
fn primary(label: &str, action: impl Fn(&mut State) + 'static) -> El {
    row()
        .h(32.)
        .px(10.)
        .radius(8.)
        .center()
        .role("button")
        .label(label)
        .focusable(true)
        .fill(rune::color::hex("#f5f5f5").unwrap())
        .child(text(label.to_owned()).font(tok::type_::BODY).color(rune::color::hex("#171717").unwrap()))
        .on_press(action)
}
fn copy(label: &str, value: String) -> El {
    row()
        .h(32.)
        .items_center()
        .px(8.)
        .role("button")
        .label(label)
        .child(text(label.to_string()).color(tok::theme(true).text))
        .on_press_tx(move |_: &mut State, tx| tx.copy(value.clone()))
}
fn summary(grant: &Value, pages: &[Value]) -> String {
    if enabled(grant, "admin") {
        return "Admin".into();
    }
    for (save, label) in [(false, "Read only"), (true, "Read and save")] {
        if *grant == preset(save) {
            return label.into();
        }
    }
    let mut parts = Vec::new();
    let books: Vec<_> = [("read", "read"), ("create", "save new"), ("edit", "edit tags and notes")]
        .into_iter()
        .filter_map(|(k, n)| enabled(&grant["bookmarks"], k).then_some(n))
        .collect();
    if !books.is_empty() {
        parts.push(format!("Bookmarks: {}", books.join(", ")))
    }
    let mut groups: Vec<(&Value, Vec<&str>)> = Vec::new();
    for op in OPS {
        let scope = &grant["notes"][op];
        if scope != true && values(scope).is_empty() {
            continue;
        }
        if let Some((_, ops)) = groups.iter_mut().find(|(other, _)| *other == scope) {
            ops.push(op)
        } else {
            groups.push((scope, vec![op]));
        }
    }
    let notes: Vec<_> = groups
        .into_iter()
        .map(|(scope, ops)| {
            let mut label = ops.join(", ");
            if let Some(ids) = scope.as_array() {
                let place = if ids.len() == 1 {
                    pages.iter().find(|p| p["id"] == ids[0]).and_then(|p| p["title"].as_str())
                } else {
                    None
                };
                label += &format!(" in {}", place.map(String::from).unwrap_or_else(|| format!("{} pages", ids.len())));
            }
            label
        })
        .collect();
    if !notes.is_empty() {
        parts.push(format!("Notes: {}", notes.join("; ")))
    }
    if parts.is_empty() { "No access".into() } else { parts.join(". ") }
}

pub(super) fn header(s: &Settings) -> (String, El) {
    if let Some(id) = &s.connections.editing {
        let new = id.is_empty();
        let title = if new {
            "New connection"
        } else {
            values(&s.data.connections)
                .iter()
                .find(|v| v["id"] == *id)
                .map(|v| field(v, "name"))
                .unwrap_or("Connection")
        };
        let path = if new { "api/connections".into() } else { format!("api/connections/{id}") };
        let buttons = row()
            .gap(4.)
            .items_center()
            .child(button("Cancel", false, |s| s.settings.connections.editing = None))
            .child(
                primary(if new { "Create key" } else { "Save" }, move |s| {
                    let body = json!({"name":s.settings.input.text.trim(),"grant":s.settings.connections.grant});
                    send(s, if new { "POST" } else { "PATCH" }, &path, body);
                })
                .key("connection-save")
                .disabled(s.busy || s.input.text.trim().is_empty()),
            );
        (title.to_owned(), buttons)
    } else {
        (
            "AI connections".into(),
            primary("+ New connection", |s| edit(&mut s.settings, &Value::Null))
                .label("New connection")
                .key("new-connection"),
        )
    }
}
pub(super) fn view(state: &State, narrow: bool) -> El {
    let s = &state.settings;
    if let Some(id) = &s.connections.editing {
        return editor(state, id);
    }
    let mut out = col().w_full().gap(12.);
    if let Some(key) = &s.connections.secret {
        let config = json!({"mcpServers":{"bookmarkest":{"type":"http","url":endpoint(&state.base,"mcp").as_str(),"headers":{"Authorization":format!("Bearer {key}")}}}});
        out = out.child(
            col()
                .w_full()
                .padding(12.)
                .gap(8.)
                .radius(10.)
                .fill(tok::theme(true).card)
                .child(title(&format!("Key for {}", s.connections.secret_name)))
                .child(text(key.clone()).selectable(true).wrap().color(tok::theme(true).text))
                .child(heading("Shown only now."))
                .child(
                    row()
                        .flex_wrap()
                        .child(copy("Copy config", serde_json::to_string_pretty(&config).unwrap()))
                        .child(copy("Copy key", key.clone()))
                        .child(button("Done", false, |s| s.settings.connections.secret = None).key("connection-done")),
                ),
        );
    }
    if values(&s.data.connections).is_empty() && s.connections.secret.is_none() {
        return out.child(
            col()
                .w_full()
                .h(120.)
                .gap(10.)
                .center()
                .child(icons::icon(state, "KeyRound"))
                .child(heading("Give each AI app its own key")),
        );
    }
    out = out.child(heading("Connections"));
    for record in values(&s.data.connections) {
        let name = field(record, "name");
        let id = field(record, "id");
        let c = record.clone();
        let caption = col()
            .grow(1.)
            .shrink()
            .gap(2.)
            .key(format!("connection-edit-{id}"))
            .role("button")
            .label(name)
            .focusable(true)
            .child(text(name.to_owned()).truncate().font(tok::type_::BODY).color(tok::theme(true).text))
            .child(heading(&summary(&record["grant"], values(&state.pages))).truncate())
            .on_press(move |s: &mut State| edit(&mut s.settings, &c));
        let mut line =
            row().min_h(48.).px(12.).gap(6.).items_center().radius(8.).fill(tok::theme(true).card).child(caption);
        if !narrow {
            let used = record["lastUsedAt"]
                .as_str()
                .map(|date| format!("Used {}", crate::library::date(date)))
                .unwrap_or_else(|| "Never used".into());
            line = line.child(heading(&used));
        }
        for (rotate, txt, icon) in [(true, "New key", "RefreshCw"), (false, "Revoke", "Trash2")] {
            let key = format!("connection-{}-{id}", if rotate { "rotate" } else { "revoke" });
            let record = (id.to_owned(), name.to_owned(), rotate);
            line = line.child(
                el().key(key)
                    .size(30., 30.)
                    .center()
                    .role("button")
                    .label(format!("{txt} {name}"))
                    .focusable(true)
                    .child(icons::icon(state, icon))
                    .on_press(move |s: &mut State| s.settings.connections.pending = Some(record.clone())),
            );
        }
        out = out.child(line);
    }
    out
}
pub(super) fn confirmation(s: &Settings, width: f32) -> Option<El> {
    let (id, name, rotate) = s.connections.pending.as_ref()?;
    let (question, label, description, method, path) = if *rotate {
        (
            format!("Replace the key of {name}?"),
            "New key",
            "The current key stops working now.",
            "POST",
            format!("api/connections/{id}/rotate"),
        )
    } else {
        (format!("Revoke {name}?"), "Revoke", "Its key stops working now.", "DELETE", format!("api/connections/{id}"))
    };
    let panel = col()
        .w((width - 32.).clamp(1., 400.))
        .padding(20.)
        .gap(8.)
        .child(title(&question))
        .child(heading(description))
        .child(
            row()
                .gap(6.)
                .child(button("Cancel", false, |s| s.settings.connections.pending = None))
                .child(action(label, method, path, json!({})).key("connection-confirm").disabled(s.busy)),
        );
    let trigger = format!("connection-{}-{id}", if *rotate { "rotate" } else { "revoke" });
    Some(dialog::show("connection-confirmation", &question, &trigger, col().center(), panel, s.busy, |s| {
        s.settings.connections.pending = None
    }))
}
impl Connections {
    pub(super) fn saved(&mut self, response: &Value) {
        self.editing = None;
        self.pending = None;
        self.secret = response["key"].as_str().map(str::to_owned);
        self.secret_name = field(&response["connection"], "name").into();
    }
}
