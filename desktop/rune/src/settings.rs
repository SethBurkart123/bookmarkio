mod accounts;
mod connections;
mod search;
mod storage;
use super::{State, button, dialog, field, get, icons};
use accounts::{account_pane, account_row, import_file};
use rune::{El, Latest, ScrollSpec, TextEdit, Waker, col, el, row, text, text_input, tok};
use rune_kit::{Kit, Spinner, Switch};
use search::search;
use serde_json::{Value, json};
pub(crate) use storage::bytes;
use storage::{media, sources, storage};
use url::Url;

#[derive(Default)]
struct Data {
    connections: Value,
    plugins: Value,
    accounts: Value,
    search: Value,
    policy: Value,
    sources: Value,
    usage: Value,
}

pub struct Settings {
    pub visible: bool,
    connections: connections::Connections,
    page: String,
    data: Data,
    input: TextEdit,
    menu: String,
    narrow_pane: bool,
    account_choice: String,
    catalog_query: TextEdit,
    model_picker: rune_kit::ComboboxState,
    model_choice: String,
    confirm: String,
    error: String,
    busy: bool,
    stopped: bool,
    load: Latest<Result<Data, String>>,
    update: Latest<Result<Value, String>>,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            connections: Default::default(),
            visible: false,
            page: "storage".into(),
            data: Data::default(),
            input: TextEdit::new(""),
            menu: String::new(),
            narrow_pane: false,
            account_choice: String::new(),
            catalog_query: TextEdit::new(""),
            model_picker: Default::default(),
            model_choice: String::new(),
            confirm: String::new(),
            error: String::new(),
            busy: false,
            stopped: false,
            load: Latest::default(),
            update: Latest::default(),
        }
    }
}
fn values(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn enabled(v: &Value, key: &str) -> bool {
    v[key].as_bool().unwrap_or(false)
}
fn endpoint(base: &Url, path: &str) -> Url {
    base.join(path).expect("settings API path")
}
impl Settings {
    pub fn platform(&mut self, base: &Url, id: &str) {
        self.select(id);
        self.open(base);
        self.narrow_pane = true;
    }
    pub fn stop_sync(&mut self, base: &Url, id: &str) {
        self.send(base, "POST", &format!("api/accounts/{id}/cancel"), json!({}));
    }
    pub fn set_waker(&mut self, w: Waker) {
        self.load.set_waker(w.clone());
        self.update.set_waker(w);
    }
    pub fn open(&mut self, base: &Url) {
        if self.visible {
            if !self.load.is_pending() && !self.busy {
                self.refresh(base, true);
            }
        } else {
            self.connections = Default::default();
            self.visible = true;
            self.narrow_pane = false;
            self.refresh(base, false);
        }
    }
    fn select(&mut self, page: &str) {
        self.page = page.into();
        self.narrow_pane = true;
        self.account_choice.clear();
        self.catalog_query = TextEdit::new("");
        self.model_picker = Default::default();
        self.model_choice.clear();
        self.connections = Default::default();
        self.menu.clear();
        self.confirm.clear();
        self.input = TextEdit::new("");
        self.error.clear();
    }
    fn refresh(&mut self, base: &Url, activity_only: bool) {
        self.load.request(
            (
                base.clone(),
                activity_only,
                matches!(self.page.as_str(), "add-platform" | "add-search"),
                self.page == "connections",
                self.page == "storage",
            ),
            |(base, activity_only, sources, connections, storage)| {
                Ok(Data {
                    usage: if storage && !activity_only {
                        get(endpoint(&base, "api/media/usage"))?
                    } else {
                        Value::Null
                    },
                    connections: if connections && !activity_only {
                        get(endpoint(&base, "api/connections"))?
                    } else {
                        Value::Null
                    },
                    plugins: if activity_only { Value::Null } else { get(endpoint(&base, "api/plugins"))? },
                    accounts: get(endpoint(&base, "api/accounts"))?,
                    search: get(endpoint(&base, "api/search"))?,
                    policy: if activity_only { Value::Null } else { get(endpoint(&base, "api/media/policy"))? },
                    sources: if sources && !activity_only { get(endpoint(&base, "api/sources"))? } else { Value::Null },
                })
            },
        );
    }
    pub fn poll(&mut self, base: &Url) -> bool {
        if let Some(result) = self.update.take() {
            self.busy = false;
            match result {
                Ok(response) => {
                    if response["serverStopped"] == true {
                        self.stopped = true;
                        return true;
                    }
                    if response["modelChanged"] == true {
                        self.model_choice.clear();
                    }
                    if self.page == "connections" {
                        self.connections.saved(&response);
                    }
                    if let Some(added) = response["added"].as_u64() {
                        self.error =
                            format!("{added} added · {} already saved", response["existing"].as_u64().unwrap_or(0));
                    }
                    if self.visible {
                        self.refresh(base, false);
                    }
                }
                Err(error) => self.error = error,
            }
            return true;
        }
        if let Some(result) = self.load.take() {
            match result {
                Ok(mut data) => {
                    if data.usage.is_null() {
                        data.usage = self.data.usage.take();
                    }
                    if data.connections.is_null() {
                        data.connections = self.data.connections.take();
                    }
                    if data.plugins.is_null() {
                        data.plugins = self.data.plugins.take();
                    }
                    if data.policy.is_null() {
                        data.policy = self.data.policy.take();
                    }
                    if data.sources.is_null() {
                        data.sources = self.data.sources.take();
                    }
                    self.data = data;
                }
                Err(error) => self.error = error,
            }
            return true;
        }
        false
    }
    fn send(&mut self, base: &Url, method: &'static str, path: &str, payload: Value) {
        if self.busy {
            return;
        }
        self.error.clear();
        self.confirm.clear();
        self.menu.clear();
        self.busy = true;
        self.update.request((endpoint(base, path), payload), move |(url, payload)| {
            let req = match method {
                "POST" => ureq::post(url.as_str()),
                "PATCH" => ureq::patch(url.as_str()),
                "DELETE" => ureq::delete(url.as_str()).force_send_body(),
                "PUT" => ureq::put(url.as_str()),
                _ => return Err("Unknown settings operation".into()),
            };
            let mut r =
                req.config().http_status_as_error(false).build().send_json(payload).map_err(|e| e.to_string())?;
            if !r.status().is_success() {
                let status = r.status().to_string();
                return Err(r
                    .body_mut()
                    .read_json::<Value>()
                    .ok()
                    .and_then(|v| v["error"].as_str().map(str::to_string))
                    .unwrap_or(status));
            }
            if url.path() == "/api/search/models" {
                return Ok(json!({"modelChanged":true}));
            }
            if url.path() == "/api/shutdown" {
                return Ok(json!({"serverStopped":true}));
            }
            r.body_mut().read_json().map_err(|e| e.to_string())
        });
    }
}
fn heading(label: &str) -> El {
    text(label.to_string()).font(tok::type_::LABEL).color(tok::theme(true).text_secondary)
}
fn title(label: &str) -> El {
    text(label.to_string()).font(rune::TextStyle::new(19., 600.)).color(tok::theme(true).text)
}
fn section(label: &str) -> El {
    col().gap(5.).pt(12.).child(heading(label))
}
fn nav_section(name: &str) -> El {
    row().mt(18.).h(28.).px(8.).items_center().child(heading(name))
}
fn show_tab(s: &mut State, id: &str) {
    s.settings.select(id);
    if matches!(id, "add-platform" | "add-search" | "connections" | "storage") {
        s.settings.refresh(&s.base, false);
    }
}

fn nav(state: &State, name: &str, id: &str, narrow: bool) -> El {
    let id = id.to_string();
    let key = format!("settings-tab-{id}");
    let icon = match id.as_str() {
        "storage" => icons::icon(state, "HardDrive"),
        "connections" => icons::icon(state, "Bot"),
        "add-platform" | "add-search" => icons::icon(state, "Plus"),
        "semantic" => icons::icon(state, "Sparkles"),
        "search" | "keyword" | "fuzzy" | "cross-encoder" => icons::icon(state, "Search"),
        _ => icons::scope(state, &id),
    };
    let t = tok::theme(true);
    let selected = state.settings.page == id;
    let item =
        row().h(if narrow { 40. } else { 32. }).w_full().px(8.).gap(10.).items_center().radius(7.).child(icon).child(
            text(name.to_string()).font(rune::TextStyle::new(13., 500.)).color(if selected {
                t.text
            } else {
                t.text_secondary
            }),
        );
    (if selected { item.fill(t.card).autofocus() } else { item })
        .key(key)
        .role("tab")
        .a11y_selected(selected)
        .tab_index(if selected { 0 } else { -1 })
        .label(name)
        .focusable(true)
        .focus_ring(1., 0., rune::color::hex("#477fc5").unwrap())
        .on_key_preview(move |_: &mut State, ev, tx| {
            let key = ev.key.clone();
            if !matches!(key, rune::Key::Down | rune::Key::Up | rune::Key::Home | rune::Key::End) {
                return false;
            }
            tx.read_elements(move |s: &mut State, els, tx| {
                let tabs: Vec<_> = els
                    .iter()
                    .filter(|e| !e.inert && !e.exiting && e.role == "tab")
                    .filter_map(|e| Some((e.key.as_deref()?.strip_prefix("settings-tab-")?, e.focused)))
                    .collect();
                let Some(index) = tabs.iter().position(|(_, focused)| *focused) else { return };
                let index = match key {
                    rune::Key::Down => (index + 1) % tabs.len(),
                    rune::Key::Up => (index + tabs.len() - 1) % tabs.len(),
                    rune::Key::Home => 0,
                    _ => tabs.len() - 1,
                };
                let id = tabs[index].0;
                show_tab(s, id);
                if narrow {
                    s.settings.narrow_pane = false;
                }
                let key = format!("settings-tab-{id}");
                tx.scroll_into_view_in("settings-navigation", &key);
                tx.focus(key, true);
            });
            true
        })
        .on_press(move |s: &mut State| show_tab(s, &id))
}
fn entry(name: &str, trailing: El) -> El {
    row()
        .w_full()
        .items_center()
        .gap(8.)
        .px(12.)
        .py(7.)
        .radius(7.)
        .fill(tok::theme(true).card)
        .child(text(name.to_string()).grow(1.).shrink().font(tok::type_::BODY).color(tok::theme(true).text))
        .child(trailing)
}
fn send(s: &mut State, method: &'static str, path: &str, payload: Value) {
    s.settings.send(&s.base, method, path, payload);
}
fn action(label: &str, method: &'static str, path: String, payload: Value) -> El {
    let key = format!("{method} {path} {label}");
    button(label, false, move |s| send(s, method, &path, payload.clone())).key(key).role("button").label(label)
}
fn switch_theme() -> Kit {
    let mut kit = Kit::neutral(true);
    kit.c.knob = rune::color::hex("#171717").unwrap();
    kit.c.knob_on = kit.c.knob;
    kit.c.bg_accent = rune::color::hex("#539eff").unwrap();
    kit.c.layer_04 = rune::color::hex("#303030").unwrap();
    kit
}
fn switch_control(label: &str, on: bool, method: &'static str, path: String, payload: Value) -> El {
    let switch = Switch::new(on)
        .flat()
        .label(label)
        .hide_label()
        .on_toggle(move |s: &mut State| send(s, method, &path, payload.clone()))
        .build(&switch_theme());
    switch.key(format!("settings-toggle-{label}"))
}
fn toggle(label: &str, on: bool, method: &'static str, path: String, payload: Value) -> El {
    entry(label, switch_control(label, on, method, path, payload))
}
fn menu(s: &Settings, id: &str, name: &str) -> El {
    let key = id.to_string();
    button(&format!("{name}  ⌄"), s.menu == id, move |s| {
        s.settings.menu = if s.settings.menu == key { String::new() } else { key.clone() };
    })
    .key(format!("settings-menu-{id}"))
}
fn confirm(s: &Settings, name: &str, path: String, payload: Value) -> El {
    let key = format!("{path}{payload}");
    if s.confirm == key {
        action("Confirm removal", "DELETE", path, payload)
    } else {
        button(name, false, move |s| s.settings.confirm = key.clone())
            .key(format!("confirm-{path}"))
            .role("button")
            .label(name)
    }
}
fn fields(s: &Settings, plugin: &Value) -> El {
    let mut out = col().gap(4.);
    for f in values(&plugin["settings"]) {
        let key = field(f, "key");
        let selected = plugin["values"].get(key).unwrap_or(&f["default"]);
        let name =
            values(&f["options"]).iter().find(|o| &o["value"] == selected).map(|o| field(o, "label")).unwrap_or("");
        out = out.child(entry(field(f, "label"), menu(s, key, name)));
        if s.menu == key {
            for o in values(&f["options"]) {
                out = out.child(action(
                    field(o, "label"),
                    "PUT",
                    format!("api/plugins/{}/settings", field(plugin, "id")),
                    json!({key:o["value"]}),
                ));
            }
        }
    }
    out
}
pub fn view(state: &State, size: (f32, f32)) -> El {
    let s = &state.settings;
    let scroll = ScrollSpec { stick_bottom: false };
    let narrow = size.0 < 640.;
    let mut overlays = Vec::new();
    let mut navlist = col()
        .key("settings-navigation")
        .w(if narrow { (size.0 - 33.).max(1.) } else { 240. })
        .h_full()
        .px(12.)
        .pl(13.)
        .pt(if narrow { 13. } else { 25. })
        .pb(12.)
        .gap(2.)
        .scroll(scroll)
        .fill(rune::color::hex("#101010").unwrap())
        .child(
            row()
                .h(22.)
                .items_center()
                .px(8.)
                .child(text("Settings").font(rune::TextStyle::new(16., 600.)).color(tok::theme(true).text)),
        )
        .child(nav_section("App"))
        .child(nav(state, "Storage", "storage", narrow))
        .child(nav(state, "AI connections", "connections", narrow))
        .child(nav_section("Search"))
        .child(nav(state, "Search", "search", narrow));
    let mut engines: Vec<_> = ["engines", "rerankers"]
        .into_iter()
        .flat_map(|key| values(&s.data.search[key]).iter().map(move |e| (e, key == "rerankers")))
        .map(|(e, r)| {
            let (on, change) = search::engine_change(&s.data.search, e, r);
            (e, on, change)
        })
        .collect();
    engines.sort_by_key(|(e, on, _)| (!*on, field(e, "name").to_lowercase()));
    let mut name = s.page.clone();
    for (e, on, change) in engines {
        let title = field(e, "name");
        let id = field(e, "id");
        let toggle = Switch::new(on)
            .flat()
            .label(format!("Use {title}"))
            .hide_label()
            .on_toggle(move |s: &mut State| send(s, "PUT", "api/search", change.clone()))
            .build(&switch_theme());
        navlist = navlist.child(
            row()
                .w_full()
                .items_center()
                .child(el().grow(1.).shrink().child(nav(state, title, id, narrow)))
                .child(toggle),
        );
        if s.page == id {
            name = title.into();
        }
    }
    navlist = navlist.child(nav(state, "Add search plugin", "add-search", narrow));
    let accounts = values(&s.data.accounts);
    let mut plugins = values(&s.data.plugins).to_vec();
    for a in accounts {
        if !plugins.iter().any(|p| p["id"] == a["plugin"]) {
            plugins.push(json!({"id":a["plugin"],"name":a["plugin"]}));
        }
    }
    let mut sorted: Vec<_> = plugins.iter().collect();
    sorted.sort_by_key(|p| (!accounts.iter().any(|a| a["plugin"] == p["id"]), field(p, "name").to_lowercase()));
    for group in ["Platforms", "Browsers", "Sources"] {
        let grouped: Vec<_> = sorted
            .iter()
            .copied()
            .filter(|p| {
                let kind = if enabled(p, "browser") {
                    "Browsers"
                } else if enabled(p, "canSync")
                    || enabled(p, "canImport")
                    || p["loginUrl"].is_string()
                    || accounts.iter().any(|a| a["plugin"] == p["id"])
                {
                    "Platforms"
                } else {
                    "Sources"
                };
                kind == group
            })
            .collect();
        if group != "Platforms" && grouped.is_empty() {
            continue;
        }
        navlist = navlist.child(nav_section(group));
        if group == "Platforms" {
            navlist = navlist.child(nav(state, "Add platform", "add-platform", narrow));
        }
        for p in grouped {
            navlist = navlist.child(nav(state, field(p, "name"), field(p, "id"), narrow));
        }
    }
    let mut pane_action = None;
    let pane = if s.page == "storage" {
        name = "Storage".into();
        storage(s)
    } else if s.page == "connections" {
        let (label, action) = connections::header(s);
        name = label;
        pane_action = Some(action);
        connections::view(state, narrow)
    } else if s.page == "add-platform" || s.page == "add-search" {
        name = if s.page == "add-platform" { "Add platform" } else { "Add search plugin" }.into();
        sources(s)
    } else if let Some(p) = plugins.iter().find(|p| field(p, "id") == s.page) {
        name = field(p, "name").into();
        let mut out = col().gap(8.);
        let own: Vec<_> = accounts.iter().filter(|a| a["plugin"] == p["id"]).collect();
        let selected = own.iter().copied().find(|a| a["id"] == s.account_choice).or(own.first().copied());
        for a in &own {
            out = out.child(account_row(state, a));
        }
        if p["loginUrl"].is_string() {
            out = out.child(menu(s, "signin", "Add account"));
            if s.menu == "signin" {
                out =
                    out.child(action("New browser profile", "POST", "api/accounts".into(), json!({"plugin":p["id"]})));
                let mut seen = std::collections::HashSet::new();
                for a in accounts {
                    let profile = field(a, "profile");
                    if seen.insert(profile)
                        && !accounts.iter().any(|b| b["plugin"] == p["id"] && b["profile"] == profile)
                    {
                        out = out.child(action(
                            &format!("Use {profile}"),
                            "POST",
                            "api/accounts".into(),
                            json!({"plugin":p["id"],"profile":profile}),
                        ));
                    }
                }
            }
        } else if enabled(p, "canSync") && enabled(p, "available") && !accounts.iter().any(|a| a["plugin"] == p["id"]) {
            out = out.child(action("Connect", "POST", "api/accounts".into(), json!({"plugin":p["id"]})));
        }
        if !accounts.iter().any(|a| a["plugin"] == p["id"]) {
            if enabled(p, "canImport") && !enabled(p, "canSync") {
                out = out.child(entry("Bookmarks file", import_file("")));
            }
            if p["available"] == false {
                out = out.child(heading("Not found on this Mac"));
            }
        }
        if let Some(a) = selected {
            out = out.child(account_pane(state, p, a));
        }
        out.child(fields(s, p))
    } else {
        if s.page == "search" {
            name = "Search".into();
        }
        search(state, &mut overlays)
    };
    let mut body = col()
        .key(format!("settings-pane-{}", s.page))
        .grow(1.)
        .shrink()
        .h_full()
        .px(if narrow { 16. } else { 24. })
        .pt(if narrow { 4. } else { 24. })
        .pb(24.)
        .gap(36.)
        .scroll(scroll)
        .child(
            row()
                .w_full()
                .items_center()
                .gap(12.)
                .child(el().size(40., 40.).radius(12.).center().border(1., rune::color::hex("#353535").unwrap()).child(
                    match s.page.as_str() {
                        "storage" => icons::icon(state, "HardDrive"),
                        "connections" => icons::icon(state, "Bot"),
                        "semantic" => icons::icon(state, "Sparkles"),
                        _ => icons::scope(state, &s.page),
                    },
                ))
                .child({
                    let mut text = col().grow(1.).child(title(&name));
                    if s.page == "storage"
                        && let Some(bytes) = s.data.usage["total"].as_u64()
                    {
                        text = text.child(heading(&format!("{} of media", storage::bytes(bytes))));
                    }
                    text
                })
                .children(pane_action)
                .pr(40.),
        );
    if !s.error.is_empty() {
        body = body.child(heading(&s.error));
    }
    if s.busy {
        body = body.child(heading("Saving…"));
    }
    let mut panel = row().w((size.0 - 32.).clamp(1., 880.)).h(if narrow {
        (size.1 - 48.).max(1.)
    } else {
        (size.1 - 32.).clamp(1., 640.)
    });
    if !narrow || !s.narrow_pane {
        panel = panel.child(navlist);
    }
    if !narrow || s.narrow_pane {
        let mut content = col().grow(1.).shrink().h_full();
        if narrow {
            content = content.child(
                button("‹  Settings", false, |s| s.settings.narrow_pane = false)
                    .mt(12.)
                    .ml(12.)
                    .key("settings-back")
                    .label("Settings")
                    .focusable(true),
            );
        }
        panel = panel.child(content.child(body.child(pane)));
    }
    panel = panel.child(
        el().key("settings-close")
            .pin(None, Some(28.), Some(20.), None)
            .size(32., 32.)
            .center()
            .role("button")
            .label("Close settings")
            .focusable(true)
            .child(icons::icon(state, "X"))
            .on_press(|s: &mut State| s.settings.visible = false),
    );
    let panel = panel.children(overlays);
    let parent = dialog::show("settings", "Settings", "open-settings", col().center(), panel, false, |s| {
        s.settings.visible = false
    });
    if let Some(prompt) = connections::confirmation(s, size.0) {
        el().pin(Some(0.), Some(0.), Some(0.), Some(0.)).child(parent.inert().a11y_hidden()).child(prompt)
    } else {
        parent
    }
}
