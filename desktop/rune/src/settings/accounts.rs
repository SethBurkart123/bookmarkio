use super::*;

pub(super) fn account_pane(s: &Settings, p: &Value, a: &Value) -> El {
    let id = field(a, "id");
    let path = format!("api/accounts/{id}");
    let display = a["label"].as_str().or(a["identity"]["name"].as_str()).unwrap_or(id);
    let mut controls = row().items_center();
    if field(a, "status") == "needs_auth" {
        controls = controls.child(action("Sign in again", "POST", format!("{path}/signin"), json!({})));
    }
    controls = controls.child(confirm(s, "Remove", path.clone(), Value::Null));
    let mut out = col().gap(5.).child(entry(display, controls));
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
    let buttons = if running {
        row().items_center().gap(6.).child(Spinner::new().size(16.).build(&Kit::neutral(true))).child(action(
            "Stop sync",
            "POST",
            format!("{path}/cancel"),
            json!({}),
        ))
    } else {
        row().items_center().child(action("Sync now", "POST", sync.clone(), json!({}))).child(menu(s, id, ""))
    };
    out = out
        .child(section("Sync"))
        .child(
            toggle("Auto-sync", enabled(a, "enabled"), "PATCH", path.clone(), json!({"enabled":!enabled(a,"enabled")}))
                .help("Check for new posts about once a day. Turn off to sync manually. Saved posts remain available."),
        )
        .child(entry(&label, buttons));
    let off = values(&a["feedsOff"]);
    if field(a, "status") == "paused" {
        out = out.child(action("Resume", "POST", format!("{path}/resume"), json!({})));
    }
    if s.menu == id {
        out = out.child(action("Resync all history", "POST", format!("{sync}?mode=complete"), json!({})));
        for f in values(&a["feeds"]).iter().filter(|f| !off.contains(&f["id"])) {
            let query = url::form_urlencoded::Serializer::new(String::new())
                .append_pair("mode", "complete")
                .append_pair("feed", field(f, "id"))
                .finish();
            out = out.child(action(
                &format!("Resync {}", field(f, "name")),
                "POST",
                format!("{sync}?{query}"),
                json!({}),
            ));
        }
    }
    out = out.child(section("What to save"));
    for f in values(&a["feeds"]) {
        let on = !off.contains(&f["id"]);
        let mut updated: Vec<_> = off.iter().filter(|id| **id != f["id"]).cloned().collect();
        if on {
            updated.push(f["id"].clone());
        }
        out = out.child(toggle(field(f, "name"), on, "PATCH", path.clone(), json!({"feedsOff":updated})));
    }
    if p["full"].is_array() {
        out =
            out.child(toggle("Load full posts", enabled(a, "full"), "PATCH", path, json!({"full":!enabled(a,"full")})));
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
