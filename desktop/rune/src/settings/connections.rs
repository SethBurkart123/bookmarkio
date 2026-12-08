use super::*;
use std::collections::HashSet;

#[derive(Default)]
pub(super) struct Connections {
    pub editing: Option<String>,
    pub custom: bool,
    pub grant: Value,
    pub secret: Option<String>,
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
        secret: None,
    };
}
fn switch(label: &str, on: bool, f: impl Fn(&mut State) + 'static) -> El {
    Switch::new(on).flat().hide_label().label(label).on_toggle(f).build(&Kit::neutral(true))
}
fn scopes(s: &Settings, pages: &[Value]) -> El {
    let notes = &s.connections.grant["notes"];
    let mut out = section("Notes");
    let actions = ["read", "create", "edit", "delete"];
    let mut header = row().child(text("Page").grow(1.));
    for op in actions {
        header = header.child(heading(op).w(46.));
    }
    out = out.child(header);
    let mut rows = vec![("All pages".to_string(), None, vec![])];
    for p in pages {
        let mut chain = Vec::new();
        let mut visited = HashSet::new();
        let mut hidden = enabled(p, "private");
        let mut parent = p["parentId"].as_str();
        while let Some(id) = parent {
            if !visited.insert(id) {
                hidden = true;
                break;
            }
            let Some(ancestor) = pages.iter().find(|a| field(a, "id") == id) else { break };
            hidden |= enabled(ancestor, "private");
            chain.push(id);
            parent = ancestor["parentId"].as_str();
        }
        if !hidden {
            let title = p["title"].as_str().filter(|t| !t.is_empty()).unwrap_or("Untitled");
            rows.push((format!("{}{title}", "  ".repeat(chain.len())), Some(field(p, "id")), chain));
        }
    }
    for (title, id, parents) in rows {
        let mut r =
            row().h(33.).items_center().child(text(title.clone()).grow(1.).shrink().color(tok::theme(true).text));
        for op in actions {
            let scope = &notes[op];
            let all = scope == true;
            let inherited =
                id.is_some() && (all || values(scope).iter().any(|v| v.as_str().is_some_and(|s| parents.contains(&s))));
            let on = if let Some(id) = id { inherited || values(scope).contains(&json!(id)) } else { all };
            let id = id.map(String::from);
            let label = format!("{op} {title}");
            let control = if inherited {
                heading("✓").label(label)
            } else {
                switch(&label, on, move |state| {
                    let scope = &mut state.settings.connections.grant["notes"][op];
                    *scope = if let Some(id) = &id {
                        let mut list: Vec<_> = values(scope).iter().filter(|v| *v != id).cloned().collect();
                        if !on {
                            list.push(json!(id));
                        }
                        json!(list)
                    } else {
                        json!(!on)
                    };
                })
            };
            r = r.child(col().w(46.).child(control));
        }
        out = out.child(r);
    }
    out
}
fn editor(state: &State, id: &str) -> El {
    let s = &state.settings;
    let edit = &s.connections;
    let mut out = col().gap(8.).child(
        text_input(&s.input, tok::type_::BODY)
            .key("connection-name")
            .h(36.)
            .px(8.)
            .label("Connection name")
            .placeholder("Connection name", tok::theme(true).text_secondary)
            .color(tok::theme(true).text)
            .on_edit(|s: &mut State| &mut s.settings.input),
    );
    if !enabled(&edit.grant, "admin") {
        let choices = row()
            .gap(4.)
            .child(button("Read only", !edit.custom && edit.grant == preset(false), |s| {
                s.settings.connections.custom = false;
                s.settings.connections.grant = preset(false);
            }))
            .child(button("Read and save", !edit.custom && edit.grant == preset(true), |s| {
                s.settings.connections.custom = false;
                s.settings.connections.grant = preset(true);
            }))
            .child(button("Custom", edit.custom, |s| s.settings.connections.custom = true));
        out = out.child(choices);
        if edit.custom {
            out = out.child(section("Bookmarks"));
            for (key, label) in [("read", "Read"), ("create", "Save new"), ("edit", "Edit tags and notes")] {
                let on = enabled(&edit.grant["bookmarks"], key);
                out = out.child(entry(
                    label,
                    switch(label, on, move |s| s.settings.connections.grant["bookmarks"][key] = json!(!on)),
                ));
            }
            out = out.child(scopes(s, values(&state.pages)));
        }
    }
    let admin = enabled(&edit.grant, "admin");
    out = out.child(section("Admin")).child(entry(
        "Everything, plugin code included",
        switch("Admin", admin, move |s| s.settings.connections.grant["admin"] = json!(!admin)),
    ));
    if admin {
        out = out
            .child(heading("Admin can write plugins, use signed-in browsers and read private notes and local files."));
    }
    let mut actions = row().child(button("Cancel", false, |s| s.settings.connections.editing = None));
    if !s.input.text.trim().is_empty() {
        let label = if id.is_empty() { "Create key" } else { "Save" };
        let path = if id.is_empty() { "api/connections".into() } else { format!("api/connections/{id}") };
        actions = actions.child(
            action(
                label,
                if id.is_empty() { "POST" } else { "PATCH" },
                path,
                json!({"name":s.input.text.trim(),"grant":edit.grant}),
            )
            .key("connection-save"),
        );
    }
    out.child(actions)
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
pub(super) fn view(state: &State) -> El {
    let s = &state.settings;
    if let Some(id) = &s.connections.editing {
        return editor(state, id);
    }
    let mut out = col()
        .gap(6.)
        .child(button("New connection", false, |s| edit(&mut s.settings, &Value::Null)).key("new-connection"));
    if let Some(key) = &s.connections.secret {
        let config = json!({"mcpServers":{"bookmarkest":{"type":"http","url":endpoint(&state.base,"mcp").as_str(),"headers":{"Authorization":format!("Bearer {key}")}}}});
        out = out.child(heading("Key shown only now")).child(text(key.clone()).color(tok::theme(true).text)).child(
            row()
                .child(copy("Copy key", key.clone()))
                .child(copy("Copy config", serde_json::to_string_pretty(&config).unwrap()))
                .child(button("Done", false, |s| s.settings.connections.secret = None)),
        );
    }
    for c in values(&s.data.connections) {
        let item = c.clone();
        let path = format!("api/connections/{}", field(c, "id"));
        let rotate = format!("{path}/rotate");
        let renew = if s.confirm == rotate {
            action("Replace key", "POST", rotate, json!({}))
        } else {
            button("New key", false, move |s| s.settings.confirm = rotate.clone())
        };
        let edit = button(field(c, "name"), false, move |s| edit(&mut s.settings, &item));
        out = out.child(row().items_center().child(edit.grow(1.)).child(renew).child(confirm(
            s,
            "Revoke",
            path,
            Value::Null,
        )));
    }
    out
}
