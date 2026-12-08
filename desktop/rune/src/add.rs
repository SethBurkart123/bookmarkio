use super::*;
use std::{
    io::{Cursor, Read},
    path::PathBuf,
    time::Duration,
};

pub struct Draft {
    pub url: TextEdit,
    pub files: Vec<PathBuf>,
    plugin: Option<String>,
    preview: Latest<Result<Value, String>>,
    post: Option<Value>,
    error: String,
}
impl Draft {
    pub fn new(w: &rune::Waker) -> Self {
        let preview = Latest::default().debounce(Duration::from_millis(400));
        preview.set_waker(w.clone());
        Self {
            url: TextEdit::new(""),
            files: vec![],
            plugin: None,
            preview,
            post: None,
            error: String::new(),
        }
    }
    fn preview(&mut self, base: &Url) {
        self.post = None;
        self.error.clear();
        self.preview.cancel();
        if Url::parse(self.url.text.trim()).is_err() {
            return;
        }
        let mut url = base.join("api/bookmarks/preview").unwrap();
        url.set_query(Some("format=native"));
        let mut input = serde_json::json!({"url":self.url.text.trim(),"quick":true});
        if let Some(id) = &self.plugin {
            input["plugin"] = id.clone().into();
        }
        self.preview.request((url, input), |(url, input)| {
            ureq::post(url.as_str())
                .send_json(input)
                .map_err(|e| e.to_string())?
                .body_mut()
                .read_json()
                .map_err(|e| e.to_string())
        });
    }
    pub fn poll(&mut self) -> bool {
        let Some(result) = self.preview.take() else {
            return false;
        };
        match result {
            Ok(v) => self.post = Some(v),
            Err(e) => self.error = e,
        }
        true
    }
    pub fn bookmark(&self) -> Value {
        let mut input = serde_json::json!({"url":self.url.text.trim()});
        if let Some(id) = &self.plugin {
            input["plugin"] = id.clone().into();
        }
        input
    }
}
pub fn upload(url: Url, files: Vec<PathBuf>) -> Result<Value, String> {
    let boundary = format!(
        "bookmarkio-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    );
    let mut stream: Box<dyn Read> = Box::new(std::io::empty());
    for file in files {
        let name = file
            .file_name()
            .ok_or("Missing filename")?
            .to_string_lossy()
            .replace(['\r', '\n', '"'], "_");
        let prefix = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: application/octet-stream\r\n\r\n"
        );
        stream = Box::new(
            stream
                .chain(Cursor::new(prefix))
                .chain(std::fs::File::open(file).map_err(|e| e.to_string())?)
                .chain(Cursor::new(b"\r\n")),
        );
    }
    let mut stream = stream.chain(Cursor::new(format!("--{boundary}--\r\n")));
    let result: Vec<Value> = ureq::post(url.as_str())
        .header(
            "Content-Type",
            &format!("multipart/form-data; boundary={boundary}"),
        )
        .send(ureq::SendBody::from_reader(&mut stream))
        .map_err(|e| e.to_string())?
        .body_mut()
        .read_json()
        .map_err(|e| e.to_string())?;
    result
        .into_iter()
        .next()
        .ok_or("No files saved".to_string())
}
pub fn open(s: &mut State, files: &[PathBuf]) {
    let Some(w) = &s.wake else { return };
    let draft = s.add.get_or_insert_with(|| Draft::new(w));
    draft.files.extend_from_slice(files);
}
pub fn view(s: &State, d: &Draft, size: (f32, f32)) -> El {
    let t = tok::theme(true);
    let can_save = !s.saving && (!d.url.text.trim().is_empty() || !d.files.is_empty());
    let attach = el()
        .key("add-files")
        .role("button")
        .label("Attach files")
        .focusable(true)
        .size(32., 32.)
        .radius(8.)
        .center()
        .child(icons::icon(s, "Paperclip"))
        .on_press_tx(|_: &mut State, tx| {
            tx.open_files(
                rune::FileDialogOptions {
                    title: "Attach files".into(),
                    ..Default::default()
                },
                |s: &mut State, result, _| match result {
                    Ok(Some(files)) => open(s, &files),
                    Ok(None) => {}
                    Err(e) => s.error = e.to_string(),
                },
            );
        });
    let save = row()
        .key("add-save")
        .role("button")
        .label("Save")
        .focusable(true)
        .disabled(!can_save)
        .opacity(if can_save { 1. } else { 0.45 })
        .h(32.)
        .px(12.)
        .gap(6.)
        .center()
        .radius(16.)
        .fill(rune::color::hex("#f5f5f5").unwrap())
        .child(
            text(if s.saving { "Saving…" } else { "Save  ↵" })
                .font(tok::type_::BODY)
                .color(t.bg),
        )
        .on_press(|s: &mut State| s.save());
    let input = text_input(&d.url, tok::type_::BODY)
        .key("add-url")
        .autofocus()
        .grow(1.)
        .shrink()
        .h(36.)
        .label("Link")
        .placeholder("Paste a link to add", t.text_secondary)
        .color(t.text)
        .on_edit(|s: &mut State| &mut s.add.as_mut().unwrap().url)
        .on_input_change(|s: &mut State, _| {
            let d = s.add.as_mut().unwrap();
            d.plugin = None;
            d.preview(&s.base);
        })
        .on_submit(|s: &mut State, _| s.save());
    let width = (size.0 - 32.).clamp(1., 672.);
    let mut panel = col().w(width).max_h(size.1 * 0.8).child(
        row()
            .w_full()
            .items_center()
            .gap(8.)
            .pl(20.)
            .pr(12.)
            .py(13.)
            .child(input)
            .child(attach)
            .child(save),
    );
    let mut contents = col().w_full().gap(8.).padding(12.).scroll(ScrollSpec {
        stick_bottom: false,
    });
    if let Some(v) = &d.post {
        contents = contents.child(item(s, v, width - 26.));
        for claim in v["claims"].as_array().into_iter().flatten() {
            let id = field(claim, "id").to_string();
            contents = contents.child(button(
                field(claim, "name"),
                d.plugin.as_ref() == Some(&id),
                move |s| {
                    if let Some(d) = &mut s.add {
                        d.plugin = Some(id.clone());
                        d.preview(&s.base);
                    }
                },
            ));
        }
    }
    if !d.error.is_empty() {
        contents = contents.child(text(d.error.clone()).color(t.text_secondary));
    }
    for (i, f) in d.files.iter().enumerate() {
        contents = contents.child(
            row()
                .items_center()
                .child(
                    text(
                        f.file_name()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .into_owned(),
                    )
                    .grow(1.)
                    .color(t.text),
                )
                .child(button("Remove", false, move |s| {
                    if let Some(d) = &mut s.add {
                        d.files.remove(i);
                    }
                })),
        );
    }

    if d.post.is_some() || !d.error.is_empty() || !d.files.is_empty() {
        panel = panel.child(contents);
    }
    dialog::show(
        "add",
        "Add a link",
        "open-add",
        col().items_center().pt(size.1 * 0.12),
        panel,
        s.saving,
        |s| s.add = None,
    )
}
