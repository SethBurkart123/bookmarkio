use super::*;

pub(super) fn account_row(state: &State, a: &Value) -> El {
    let id = field(a, "id").to_owned();
    let path = format!("api/accounts/{id}");
    let display = a["label"].as_str().or(a["identity"]["name"].as_str()).unwrap_or(&id);
    let mut controls = row()
        .gap(6.)
        .items_center()
        .child(icons::icon(state, "Bookmark"))
        .child(heading(&format!("{}", a["count"].as_u64().unwrap_or(0))));
    if field(a, "status") == "needs_auth" {
        controls = controls.child(action("Sign in again", "POST", format!("{path}/signin"), json!({})));
    }
    let avatar = a["identity"]["avatar"]
        .as_str()
        .and_then(|url| state.images.as_ref()?.get(state.base.as_str(), url, 24., 2.))
        .map(|img| el().size(24., 24.).clip_rounded(12.).pixels_fit(img.pixels(), rune::SurfaceFit::Fill))
        .unwrap_or_else(|| icons::scope(state, field(a, "plugin")));
    let name = display.to_owned();
    let edit_key = format!("rename-{id}");
    let display_name = if state.settings.menu == edit_key {
        let rename_path = path.clone();
        text_input(&state.settings.input, tok::type_::BODY)
            .key("settings-account-name")
            .h(32.)
            .label("Name")
            .color(tok::theme(true).text)
            .autofocus()
            .on_edit(|s: &mut State| &mut s.settings.input)
            .on_submit(move |s: &mut State, _| {
                let label = s.settings.input.text.trim().to_owned();
                s.settings.menu.clear();
                send(s, "PATCH", &rename_path, json!({"label":label}));
            })
            .on_escape(|s: &mut State, _| s.settings.menu.clear())
    } else {
        let id = id.clone();
        let key = edit_key.clone();
        let name = name.clone();
        row()
            .h(32.)
            .items_center()
            .key(edit_key)
            .role("button")
            .focusable(true)
            .label(format!("Rename {name}"))
            .child(text(name.clone()).font(tok::type_::BODY).truncate().color(tok::theme(true).text))
            .on_press_tx(move |s: &mut State, tx| {
                s.settings.account_choice = id.clone();
                s.settings.menu = key.clone();
                s.settings.input = TextEdit::new(&name);
                tx.focus("settings-account-name", true);
            })
    };

    let removal = if state.settings.confirm == format!("{path}null") {
        confirm(&state.settings, "Remove", path.clone(), Value::Null)
    } else {
        let path = path.clone();
        el().size(32., 32.)
            .center()
            .key(format!("remove-{id}"))
            .role("button")
            .label("Remove account")
            .focusable(true)
            .child(icons::icon(state, "Trash2"))
            .on_press(move |s: &mut State| s.settings.confirm = format!("{path}null"))
    };
    row()
        .min_h(48.)
        .gap(8.)
        .items_center()
        .px(12.)
        .radius(12.)
        .border(1., rune::color::hex("#353535").unwrap())
        .child(avatar)
        .child({
            let row = row().grow(1.).shrink().gap(6.).items_center().child(display_name.shrink());
            if let Some(handle) = a["identity"]["handle"].as_str() {
                row.child(heading(handle).shrink().truncate())
            } else {
                row
            }
        })
        .child(controls)
        .child(removal)
        .on_press(move |s: &mut State| s.settings.account_choice = id.clone())
}

pub(super) fn group(title: &str, rows: Vec<El>) -> El {
    col().gap(8.).child(row().h(28.).items_center().pl(4.).child(heading(title))).child(
        col()
            .w_full()
            .gap(1.)
            .radius(12.)
            .clip_rounded(12.)
            .border(1., rune::color::hex("#343434").unwrap())
            .fill(rune::color::hex("#343434").unwrap())
            .children(rows.into_iter().map(|e| e.min_h(48.).radius(0.))),
    )
}

pub(super) fn account_pane(state: &State, p: &Value, a: &Value) -> El {
    let s = &state.settings;
    let id = field(a, "id");
    let path = format!("api/accounts/{id}");
    let mut out = col().pt(24.).gap(32.);
    if let Some(error) = a["lastError"].as_str() {
        out = out.child(heading(error));
    }
    let running = field(a, "status") == "syncing";
    let feed = field(&a["progress"], "feed");
    let label = if !running {
        "Manual sync".into()
    } else if feed.is_empty() {
        "Syncing…".into()
    } else {
        format!("Syncing {feed}…")
    };
    let sync = format!("{path}/sync");
    let off = values(&a["feedsOff"]);
    let locked = matches!(field(a, "status"), "needs_auth" | "paused");
    let buttons = if running {
        row().items_center().gap(6.).child(Spinner::new().size(16.).build(&Kit::neutral(true))).child(action(
            "Stop sync",
            "POST",
            format!("{path}/cancel"),
            json!({}),
        ))
    } else {
        let mut options = rune::PopupMenu::new().item(rune::PopupItem::new("all", "Resync all history"));
        for f in values(&a["feeds"]).iter().filter(|f| !off.contains(&f["id"])) {
            options = options.item(rune::PopupItem::new(format!("feed:{}", field(f, "id")), field(f, "name")));
        }
        let trigger = format!("sync-options-{id}");
        let arrow = el()
            .key(&trigger)
            .role("button")
            .label("More sync options")
            .focusable(true)
            .size(28., 30.)
            .center()
            .child(icons::icon(state, "ChevronDown"))
            .on_press_tx(move |_: &mut State, tx| {
                let sync = sync.clone();
                tx.popup_menu(options.clone(), &trigger, move |s: &mut State, pick, _| {
                    let Some(pick) = pick else { return };
                    let mut query = url::form_urlencoded::Serializer::new(String::new());
                    query.append_pair("mode", "complete");
                    if let Some(id) = pick.strip_prefix("feed:") {
                        query.append_pair("feed", id);
                    }
                    send(s, "POST", &format!("{sync}?{}", query.finish()), json!({}));
                });
            });
        row()
            .items_center()
            .disabled(locked)
            .radius(8.)
            .border(1., rune::color::hex("#414141").unwrap())
            .child({
                let path = format!("{path}/sync");
                row()
                    .h(30.)
                    .px(8.)
                    .gap(5.)
                    .items_center()
                    .key(format!("sync-now-{id}"))
                    .role("button")
                    .label("Sync now")
                    .focusable(true)
                    .child(icons::icon(state, "RefreshCw"))
                    .child(text("Sync now").font(tok::type_::BODY).color(tok::theme(true).text))
                    .on_press(move |s: &mut State| send(s, "POST", &path, json!({})))
            })
            .child(el().w(1.).h(30.).fill(rune::color::hex("#414141").unwrap()))
            .child(arrow)
    };
    out = out.child(group(
        "Sync",
        vec![
            toggle("Auto-sync", enabled(a, "enabled"), "PATCH", path.clone(), json!({"enabled":!enabled(a,"enabled")}))
                .help("Check for new posts about once a day. Turn off to sync manually. Saved posts remain available."),
            entry(&label, buttons),
        ],
    ));
    if field(a, "status") == "paused" {
        out = out.child(action("Resume", "POST", format!("{path}/resume"), json!({})));
    }
    let mut feeds = Vec::new();
    for f in values(&a["feeds"]) {
        let on = !off.contains(&f["id"]);
        let mut updated: Vec<_> = off.iter().filter(|id| **id != f["id"]).cloned().collect();
        if on {
            updated.push(f["id"].clone());
        }
        let label = field(f, "name");
        let iconscope = format!("{}/{label}", p["id"].as_str().unwrap_or(""));
        feeds.push(
            row()
                .px(16.)
                .gap(12.)
                .items_center()
                .fill(tok::theme(true).card)
                .child(icons::scope(state, &iconscope))
                .child(text(label.to_owned()).font(tok::type_::BODY).grow(1.).shrink().color(tok::theme(true).text))
                .child(switch_control(label, on, "PATCH", path.clone(), json!({"feedsOff":updated}))),
        );
    }
    if let Some(features) = p["full"].as_array() {
        let mut chips = row().w_full().gap(4.).flex_wrap();
        for feature in features.iter().filter_map(Value::as_str).chain(["40 per sync"]) {
            chips = chips.child(
                row().px(5.).py(2.).radius(4.).fill(rune::color::hex("#292929").unwrap()).child(heading(feature)),
            );
        }
        feeds.push(
            row()
                .px(16.)
                .py(8.)
                .gap(12.)
                .items_center()
                .fill(tok::theme(true).card)
                .child(icons::icon(state, "ScrollText"))
                .child(col().grow(1.).shrink().gap(5.).child(heading("Load full posts")).child(chips))
                .child(switch_control(
                    "Load full posts",
                    enabled(a, "full"),
                    "PATCH",
                    path,
                    json!({"full":!enabled(a,"full")}),
                )),
        );
    }

    if !feeds.is_empty() {
        out = out.child(group("What to save", feeds));
    }
    if enabled(p, "canImport") {
        out = out.child(section("Import")).child(entry("Bookmarks file", import_file(id)));
    }
    out.child(media(s, if a["media"].is_object() { &a["media"] } else { &s.data.policy }, Some(id)))
}

pub(super) fn import_file(account: &str) -> El {
    let account = account.to_string();
    row().h(32.).items_center().px(8.).role("button").label("Choose bookmarks file").child(text("Choose file").color(tok::theme(true).text))
        .on_press_tx(move|s:&mut State,tx|{
            if s.settings.busy{return;}
            let account=account.clone();
            tx.open_file(rune::FileDialogOptions{title:"Choose bookmarks file".into(),..Default::default()},move|s:&mut State,result,_|{
                let path=match result { Ok(Some(p))=>p, Ok(None)=>return, Err(e)=>{s.settings.error=e.to_string();return;} };
                s.settings.busy=true;
                s.settings.update.request((endpoint(&s.base,"api/import"),path,account),|(url,path,account)|{
                    if std::fs::metadata(&path).map_err(|e|e.to_string())?.len()>50*1024*1024{return Err("File exceeds 50 MB".into());}
                    let bytes=std::fs::read(&path).map_err(|e|e.to_string())?;
                    let name=path.file_name().and_then(|n|n.to_str()).unwrap_or("bookmarks").replace(['"','\r','\n'],"_");
                    let boundary=format!("bookmarkio-{:x}",std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos());
                    let scope=if account.is_empty(){String::new()}else{format!("--{boundary}\r\nContent-Disposition: form-data; name=\"account\"\r\n\r\n{account}\r\n")};
                    let mut body=format!("{scope}--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: application/octet-stream\r\n\r\n").into_bytes();
                    body.extend(bytes);body.extend(format!("\r\n--{boundary}--\r\n").bytes());
                    ureq::post(url.as_str()).header("Content-Type",&format!("multipart/form-data; boundary={boundary}")).send(body.as_slice())
                        .map_err(|e|e.to_string())?.body_mut().read_json().map_err(|e|e.to_string())
                });
            });
        })
}
