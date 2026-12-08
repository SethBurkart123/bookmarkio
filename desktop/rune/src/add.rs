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
pub fn view(s: &State, d: &Draft) -> El {
    let t = tok::theme(true);
    let mut panel = col()
        .w(520.)
        .max_h(600.)
        .padding(20.)
        .gap(12.)
        .radius(12.)
        .fill(t.card)
        .scroll(ScrollSpec {
            stick_bottom: false,
        })
        .child(
            text_input(&d.url, tok::type_::BODY)
                .key("add-url")
                .h(38.)
                .label("Link")
                .placeholder("Paste a link", t.text_secondary)
                .color(t.text)
                .on_edit(|s: &mut State| &mut s.add.as_mut().unwrap().url)
                .on_input_change(|s: &mut State, _| {
                    let d = s.add.as_mut().unwrap();
                    d.plugin = None;
                    d.preview(&s.base);
                })
                .on_submit(|s: &mut State, _| s.save()),
        );
    if let Some(v) = &d.post {
        panel = panel.child(item(s, v, 470.));
        for claim in v["claims"].as_array().into_iter().flatten() {
            let id = field(claim, "id").to_string();
            panel = panel.child(button(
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
        panel = panel.child(text(d.error.clone()).color(t.text_secondary));
    }
    for (i, f) in d.files.iter().enumerate() {
        panel = panel.child(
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
    panel = panel.child(
        row()
            .items_center()
            .gap(8.)
            .child(
                el().role("button")
                    .label("Attach files")
                    .child(text("Attach files").color(t.text))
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
                    }),
            )
            .child(el().grow(1.))
            .child(button("Cancel", false, |s| {
                if !s.saving {
                    s.add = None
                }
            }))
            .child(button(
                if s.saving { "Saving…" } else { "Save" },
                false,
                |s| s.save(),
            )),
    );
    col()
        .pin(Some(0.), Some(0.), Some(0.), Some(0.))
        .role("dialog")
        .label("Add")
        .center()
        .fill(t.bg.alpha(0.8))
        .child(panel)
}
