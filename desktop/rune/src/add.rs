use super::*;
use std::{
    io::{Cursor, Read},
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicU8, Ordering},
    },
    time::{Duration, Instant},
};

#[derive(Clone)]
pub enum FileSource {
    Path(PathBuf),
    Png(Arc<[u8]>),
}
impl FileSource {
    fn name(&self) -> &std::ffi::OsStr {
        match self {
            Self::Path(path) => path.file_name().unwrap_or_default(),
            Self::Png(_) => "image.png".as_ref(),
        }
    }
}
pub struct Attachment {
    pub source: FileSource,
    bytes: Option<u64>,
    thumbnail: Option<rune::Image>,
}

pub struct Draft {
    pub url: TextEdit,
    pub files: Vec<Attachment>,
    plugin: Option<String>,
    preview: Latest<Result<Value, String>>,
    full: Latest<Result<Value, String>>,
    until: Instant,
    post: Option<Value>,
    preview_error: String,
    pub error: String,
    pub saving: bool,
    pub saved: Latest<Result<Value, String>>,
    sent: Arc<AtomicU8>,
    progress: u8,
}
impl Draft {
    pub fn is_preview(&self, value: &Value) -> bool {
        self.post
            .as_ref()
            .is_some_and(|post| std::ptr::eq(post, value))
    }

    pub fn new(w: &rune::Waker) -> Self {
        let preview = Latest::default().debounce(Duration::from_millis(400));
        preview.set_waker(w.clone());
        let full = Latest::default();
        full.set_waker(w.clone());
        let saved = Latest::default();
        saved.set_waker(w.clone());
        Self {
            saving: false,
            saved,
            full,
            until: Instant::now(),
            url: TextEdit::new(""),
            files: vec![],
            plugin: None,
            preview,
            post: None,
            preview_error: String::new(),
            error: String::new(),
            sent: Arc::default(),
            progress: 0,
        }
    }
    pub fn valid_link(&self) -> bool {
        let input = self.url.text.trim();
        (input.starts_with("https://") || input.starts_with("http://"))
            && !input.chars().any(char::is_whitespace)
            && Url::parse(input).is_ok_and(|url| url.has_host())
    }
    fn preview(&mut self, base: &Url) {
        self.post = None;
        self.preview_error.clear();
        self.error.clear();
        self.preview.cancel();
        self.full.cancel();
        self.until = Instant::now() + Duration::from_secs(20);
        if !self.valid_link() {
            return;
        }
        let mut url = base.join("api/bookmarks/preview").unwrap();
        url.set_query(Some("format=native"));
        let mut input = serde_json::json!({"url":self.url.text.trim(),"quick":true});
        if let Some(id) = &self.plugin {
            input["plugin"] = id.clone().into();
        }
        self.preview.request((url, input), post_json);
    }
    pub fn poll(&mut self, base: &Url) -> bool {
        if let Some(result) = self.preview.take() {
            let upgrade = result
                .as_ref()
                .map_or(true, |p| p["needsAuthenticatedPreview"] == true);
            match result {
                Ok(v) => self.post = Some(v),
                Err(e) => self.preview_error = e,
            }
            if upgrade && Instant::now() < self.until {
                let url = base.join("api/bookmarks/preview?format=native").unwrap();
                self.full.request((url, self.bookmark()), post_json);
            }
            return true;
        }
        if let Some(Ok(v)) = self.full.take()
            && Instant::now() <= self.until
        {
            self.preview_error.clear();
            self.post = Some(v);
            return true;
        }
        let progress = self.sent.load(Ordering::Relaxed);
        std::mem::replace(&mut self.progress, progress) != progress
    }
    pub fn begin_upload(&mut self) -> Arc<AtomicU8> {
        self.error.clear();
        self.progress = 0;
        self.sent.store(0, Ordering::Relaxed);
        self.sent.clone()
    }
    pub fn bookmark(&self) -> Value {
        let mut input = serde_json::json!({"url":self.url.text.trim()});
        if let Some(id) = &self.plugin {
            input["plugin"] = id.clone().into();
        }
        input
    }
}
pub fn post_json((url, input): (Url, Value)) -> Result<Value, String> {
    let response = ureq::post(url.as_str())
        .config()
        .http_status_as_error(false)
        .build()
        .send_json(input)
        .map_err(|e| e.to_string())?;
    response_value(response)
}
fn response_value(mut response: ureq::http::Response<ureq::Body>) -> Result<Value, String> {
    let status = response.status();
    let value: Value = response.body_mut().read_json().map_err(|e| e.to_string())?;
    if status.is_success() {
        Ok(value)
    } else {
        Err(value["error"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| status.to_string()))
    }
}
pub fn upload(
    url: Url,
    files: Vec<FileSource>,
    sent: Arc<AtomicU8>,
    wake: rune::Waker,
) -> Result<Value, String> {
    let boundary = format!(
        "bookmarkio-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    );
    let mut stream: Box<dyn Read> = Box::new(std::io::empty());
    let suffix = format!("--{boundary}--\r\n");
    let mut total = suffix.len() as u64;
    for file in files {
        let name = file
            .name()
            .to_string_lossy()
            .replace(['\r', '\n', '"'], "_");
        let prefix = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: application/octet-stream\r\n\r\n"
        );
        let (file, size): (Box<dyn Read>, u64) = match file {
            FileSource::Path(path) => {
                let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
                let size = file.metadata().map_err(|e| e.to_string())?.len();
                (Box::new(file), size)
            }
            FileSource::Png(bytes) => {
                let size = bytes.len() as u64;
                (Box::new(Cursor::new(bytes)), size)
            }
        };
        total += prefix.len() as u64 + size + 2;
        stream = Box::new(
            stream
                .chain(Cursor::new(prefix))
                .chain(file)
                .chain(Cursor::new(b"\r\n")),
        );
    }
    struct Meter<R> {
        inner: R,
        done: u64,
        total: u64,
        sent: Arc<AtomicU8>,
        wake: rune::Waker,
    }
    impl<R: Read> Read for Meter<R> {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            let n = self.inner.read(buf)?;
            self.done += n as u64;
            let percent = (100. * self.done as f64 / self.total as f64).min(100.) as u8;
            if self.sent.swap(percent, Ordering::Relaxed) != percent {
                (self.wake)();
            }
            Ok(n)
        }
    }
    let mut stream = Meter {
        inner: stream.chain(Cursor::new(suffix)),
        done: 0,
        total,
        sent,
        wake,
    };
    let response = ureq::post(url.as_str())
        .config()
        .http_status_as_error(false)
        .build()
        .header(
            "Content-Type",
            &format!("multipart/form-data; boundary={boundary}"),
        )
        .send(ureq::SendBody::from_reader(&mut stream))
        .map_err(|e| e.to_string())?;
    response_value(response)?
        .get(0)
        .cloned()
        .ok_or("No files saved".to_string())
}
pub fn open(s: &mut State, files: &[PathBuf]) {
    let Some(w) = &s.wake else { return };
    let draft = s.add.get_or_insert_with(|| Draft::new(w));
    draft.error.clear();
    draft.files.extend(files.iter().map(|path| {
        let extension = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        let thumbnail = matches!(
            extension.as_str(),
            "png" | "jpg" | "jpeg" | "webp" | "gif" | "avif" | "svg"
        )
        .then(|| s.images.as_ref().map(|images| images.file_thumbnail(path)))
        .flatten();
        Attachment {
            source: FileSource::Path(path.clone()),
            bytes: path.metadata().ok().map(|m| m.len()),
            thumbnail,
        }
    }));
}
fn paste_files(s: &mut State, content: &rune::ClipboardContent) -> bool {
    if !content.files().is_empty() {
        open(s, content.files());
        return true;
    }
    let Some(image) = content.image() else {
        return false;
    };
    let bytes: Arc<[u8]> = image.png().into();
    let thumbnail = s
        .images
        .as_ref()
        .map(|images| images.png_thumbnail(bytes.clone()));
    let draft = s.add.as_mut().unwrap();
    draft.error.clear();
    draft.files.push(Attachment {
        bytes: Some(bytes.len() as u64),
        source: FileSource::Png(bytes),
        thumbnail,
    });
    true
}

pub fn view(s: &State, d: &Draft, size: (f32, f32)) -> El {
    let t = tok::theme(true);
    let error = if d.files.is_empty() && d.error.is_empty() {
        &d.preview_error
    } else {
        &d.error
    };
    let can_save = !d.saving && (d.valid_link() || !d.files.is_empty());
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
                    Err(e) => {
                        if let Some(d) = &mut s.add {
                            d.error = e.to_string();
                        }
                    }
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
            text(if d.saving { "Saving…" } else { "Save  ↵" })
                .font(tok::type_::BODY)
                .color(t.bg),
        )
        .on_press(|s: &mut State| s.save());
    let input = text_input(&d.url, rune::TextStyle::new(16., 500.))
        .key("add-url")
        .autofocus()
        .grow(1.)
        .shrink()
        .h(36.)
        .single_line()
        .label("Link")
        .placeholder("Paste a link to add", t.text_secondary.alpha(0.72))
        .color(t.text)
        .on_edit(|s: &mut State| &mut s.add.as_mut().unwrap().url)
        .on_input_paste(|s: &mut State, content, _| paste_files(s, content))
        .on_input_change(|s: &mut State, _| {
            let d = s.add.as_mut().unwrap();
            d.plugin = None;
            d.preview(&s.base);
        })
        .on_submit(|s: &mut State, _| s.save());
    let width = (size.0 - 32.).clamp(1., 672.);
    let mut bar = row()
        .w_full()
        .items_center()
        .h(62.)
        .gap(12.)
        .pl(20.)
        .pr(12.)
        .child(input)
        .child(attach);
    if let Some(claims) = d
        .post
        .as_ref()
        .and_then(|p| p["claims"].as_array())
        .filter(|claims| !claims.is_empty())
    {
        let picked = claims
            .iter()
            .find(|c| Some(field(c, "id")) == d.plugin.as_deref())
            .unwrap_or(&claims[0]);
        let options = rune::PopupMenu::new().items(claims.iter().map(|c| {
            rune::PopupItem::new(field(c, "id"), field(c, "name")).checked(c["id"] == picked["id"])
        }));
        bar = bar.child(
            row()
                .key("add-claim")
                .role("button")
                .label("Save with")
                .focusable(true)
                .items_center()
                .gap(4.)
                .child(icons::scope(s, field(picked, "id")))
                .child(text(field(picked, "name").to_owned()).font(tok::type_::BODY))
                .child(icons::icon(s, "ChevronDown"))
                .on_press_tx(move |_: &mut State, tx| {
                    tx.popup_menu(options.clone(), "add-claim", |s: &mut State, id, _| {
                        if let (Some(id), Some(draft)) = (id, &mut s.add) {
                            draft.plugin = Some(id.to_owned());
                            draft.preview(&s.base);
                        }
                    })
                }),
        );
    }
    let mut panel = col().w(width).max_h(size.1 * 0.8).child(bar.child(save));
    let mut contents = col()
        .w_full()
        .gap(12.)
        .px(20.)
        .pt(20.)
        .pb(16.)
        .scroll(ScrollSpec {
            stick_bottom: false,
        });
    if d.files.is_empty() && error.is_empty() {
        let video = Url::parse(d.url.text.trim()).ok().is_some_and(|url| {
            url.host_str().is_some_and(|host| {
                ["youtube.com", "youtu.be", "vimeo.com", "tiktok.com"]
                    .iter()
                    .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
            })
        });
        let video_height = if video { (width - 42.) * 9. / 16. } else { 0. };
        if let Some(v) = &d.post {
            contents = contents.min_h(166. + if video { video_height + 10. } else { 0. });
            contents = contents.child(item(s, v, width - 42.));
        } else if d.valid_link() {
            contents = contents.gap(10.);
            for (w, h) in [
                (128., 14.),
                (width - 42., video_height),
                ((width - 42.) * 0.92, 20.),
                ((width - 42.) * 0.67, 20.),
                (width - 42., 16.),
                ((width - 42.) * 0.8, 16.),
            ] {
                if h == 0. {
                    continue;
                }
                contents = contents.child(el().size(w, h).radius(4.).fill(t.card_border));
            }
        }
    }
    for (i, f) in d.files.iter().enumerate() {
        let thumb = el()
            .size(40., 40.)
            .radius(8.)
            .clip_rounded(8.)
            .fill(t.card)
            .center();
        let thumb = if let Some(image) = &f.thumbnail {
            thumb.pixels_fit(image.pixels(), rune::SurfaceFit::Fill)
        } else {
            thumb.child(icons::icon(s, "FileText"))
        };
        let name = f.source.name().to_string_lossy().into_owned();
        let mut info = col().grow(1.).shrink().child(
            text(name)
                .truncate()
                .font(rune::TextStyle::new(14., 500.))
                .color(t.text),
        );
        if let Some(bytes) = f.bytes {
            info = info.child(
                text(settings::bytes(bytes))
                    .font(tok::type_::LABEL)
                    .color(t.text_secondary),
            );
        }
        contents = contents.child(
            row()
                .items_center()
                .gap(12.)
                .child(thumb)
                .child(info)
                .child(
                    button("Remove", false, move |s| {
                        if let Some(d) = &mut s.add {
                            d.files.remove(i);
                            d.error.clear();
                        }
                    })
                    .key(format!("add-remove-{i}"))
                    .role("button")
                    .label("Remove attachment"),
                ),
        );
    }

    if !error.is_empty() {
        contents = contents.child(text(error.clone()).color(rune::color::hex("#ff6467").unwrap()));
    }
    if d.valid_link() || !error.is_empty() || !d.files.is_empty() {
        let divider = if d.saving && !d.files.is_empty() {
            el().role("progressbar")
                .label(format!("Uploading {}%", d.progress))
                .w_full()
                .h(2.)
                .child(
                    el().w((width - 2.) * f32::from(d.progress) / 100.)
                        .h(2.)
                        .fill(t.text),
                )
        } else {
            el().w_full().h(1.).fill(t.card_border)
        };
        panel = panel.child(divider).child(contents);
    }
    dialog::show(
        "add",
        "Add a link",
        "open-add",
        col().items_center().pt(size.1 * 0.12),
        panel.on_drop_files(|s: &mut State, files, _| open(s, files))
            .on_paste_content(|s: &mut State, content, _| {
                paste_files(s, content);
            }),
        false,
        |s| s.add = None,
    )
}
