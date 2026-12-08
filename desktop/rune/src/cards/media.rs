use super::{Images, color, tone};
use rune::{
    Cursor, Drag, El, Phase, Player, PlayerState, PopupItem, PopupMenu, SurfaceFit, TextStyle,
    Waker, col, el, row, text,
};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    time::{Duration, Instant},
};

pub enum Media {
    Image(Gallery),
    Clip(Clip),
}
pub struct Gallery {
    pub trigger: Option<String>,
    urls: Vec<String>,
    at: Rc<Cell<usize>>,
}
impl Gallery {
    fn adjacent(&self, forward: bool) -> usize {
        let n = self.urls.len();
        (self.at.get() + if forward { 1 } else { n - 1 }) % n
    }
}
pub struct Clip {
    player: Player,
    wake: Waker,
    hover: Rc<Cell<Option<f32>>>,
    volume_open: Rc<Cell<bool>>,
    volume_focused: Rc<Cell<bool>>,
    show_duration: Rc<Cell<bool>>,
    frames: Rc<RefCell<Option<rune::Thumbnails>>>,
    last: Cell<Option<(u64, bool, usize, bool)>>,
    controls: Rc<Cell<Instant>>,
    fullscreen: Rc<VideoFullscreen>,
    captions: Rc<Cell<bool>>,
    transcript: Vec<(f64, String)>,
    moments: Vec<(f64, f64)>,
}
#[derive(Default)]
struct VideoFullscreen {
    window: Cell<bool>,
    // Some(true) when the player requested a new fullscreen Space.
    owns_window: Cell<Option<bool>>,
}
impl VideoFullscreen {
    fn observe(&self, fullscreen: bool) {
        if self.window.replace(fullscreen) && !fullscreen {
            self.owns_window.set(None);
        }
    }
    fn toggle(&self, tx: &mut rune::Tx) {
        // A playing surface must move between its two hosts in a single frame.
        tx.instant();
        match self.owns_window.get() {
            None => {
                let enter = !self.window.get();
                self.owns_window.set(Some(enter));
                if enter {
                    tx.set_full_screen(true);
                }
            }
            Some(owned) => {
                self.owns_window.set(None);
                if owned {
                    tx.set_full_screen(false);
                }
            }
        }
    }
}
fn time(seconds: f64) -> String {
    let n = seconds.max(0.) as u64;
    if n >= 3600 {
        format!("{}:{:02}:{:02}", n / 3600, n / 60 % 60, n % 60)
    } else {
        format!("{}:{:02}", n / 60, n % 60)
    }
}
fn audible_volume(p: &Player) -> f32 {
    if p.muted() { 0. } else { p.volume() }
}
fn toggle_mute(p: &Player) {
    if p.volume() == 0. {
        set_volume(p, 0.25);
    } else {
        p.set_muted(!p.muted());
    }
}
fn set_volume(p: &Player, value: f32) {
    p.set_muted(false);
    p.set_volume(value.clamp(0., 1.));
}
fn toggle(p: &Player) {
    if p.is_playing() { p.pause() } else { p.play() }
}
fn tool(images: &Images, key: &str, label: &str, icon: &str) -> El {
    el().key(key.to_string())
        .size(36., 36.)
        .radius(18.)
        .center()
        .role("button")
        .label(label.to_owned())
        .focusable(true)
        .cursor(Cursor::Pointer)
        .hover_fill(color("#ffffff").alpha(0.18))
        .child(crate::icons::glyph(Some(images), icon))
}
impl Media {
    pub fn new(kind: &str, url: String, wake: Waker) -> Self {
        if kind == "image" {
            return Self::Image(Gallery {
                trigger: None,
                urls: vec![url],
                at: Default::default(),
            });
        }
        let player = if kind == "audio" {
            Player::audio(url)
        } else {
            Player::new(url.into())
        };
        player.set_waker(wake.clone());
        player.set_muted(false);
        player.play();
        Self::Clip(Clip {
            player,
            wake,
            hover: Default::default(),
            volume_open: Default::default(),
            volume_focused: Default::default(),
            show_duration: Default::default(),
            frames: Default::default(),
            last: Default::default(),
            controls: Rc::new(Cell::new(Instant::now())),
            fullscreen: Default::default(),
            captions: Default::default(),
            transcript: vec![],
            moments: vec![],
        })
    }
    pub fn source_url(&self) -> Option<&str> {
        if let Self::Clip(c) = self
            && let rune::MediaSource::Url(u) = c.player.source()
        {
            Some(u)
        } else {
            None
        }
    }
    pub fn set_gallery(&mut self, base: &url::Url, record: &serde_json::Value) {
        let Self::Image(gallery) = self else { return };
        fn collect(
            node: &serde_json::Value,
            record: &serde_json::Value,
            base: &url::Url,
            urls: &mut Vec<(usize, String)>,
        ) {
            let action = &node["action"];
            if action["kind"] == "image" {
                let attachment = action["index"]
                    .as_u64()
                    .and_then(|i| record["attachments"].get(i as usize));
                let source = attachment
                    .and_then(|a| a["path"].as_str())
                    .map(|p| format!("/media/{p}"))
                    .or_else(|| action["url"].as_str().map(String::from));
                if let Some(url) = source.and_then(|src| base.join(&src).ok()) {
                    let order = action["galleryOrder"]
                        .as_u64()
                        .map_or(urls.len(), |i| i as usize);
                    urls.push((order, url.into()));
                }
            } else if let Some(children) = node["children"].as_array() {
                for child in children {
                    collect(child, record, base, urls);
                }
            }
        }
        let mut urls = Vec::new();
        collect(&record["ui"], record, base, &mut urls);
        urls.sort_by_key(|(order, _)| *order);
        if let Some(i) = urls.iter().position(|(_, url)| url == &gallery.urls[0]) {
            gallery.urls = urls.into_iter().map(|(_, url)| url).collect();
            gallery.at.set(i);
        }
    }
    pub fn annotate(&mut self, record: &serde_json::Value) {
        let Self::Clip(c) = self else { return };
        c.transcript = record["transcript"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| Some((v["start"].as_f64()?, v["text"].as_str()?.into())))
            .collect();
        c.moments = record["moments"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| Some((v["start"].as_f64()?, v["end"].as_f64()?)))
            .collect();
        if let Some(&(start, _)) = c.moments.first() {
            c.player.seek(start);
            c.moments.sort_by(|a, b| a.0.total_cmp(&b.0));
        }
    }
    pub fn observe_window(&self, full: bool) {
        if let Self::Clip(c) = self {
            c.fullscreen.observe(full);
        }
    }
    pub fn fullscreen(&self) -> bool {
        matches!(self,Self::Clip(c) if c.fullscreen.owns_window.get().is_some())
    }
    pub fn overlay(&self) -> bool {
        matches!(self, Self::Image(_)) || self.fullscreen()
    }
    pub fn leave_fullscreen(&self, tx: &mut rune::Tx) {
        if self.fullscreen()
            && let Self::Clip(c) = self
        {
            c.fullscreen.toggle(tx);
        }
    }
    pub fn poll(&self, tx: &mut rune::Tx) -> bool {
        let Self::Clip(c) = self else { return false };
        let p = &c.player;
        let moving = p.is_playing() || p.is_seeking() || p.state() == PlayerState::Loading;
        if tx.focus_visible() && tx.focus_within("native-video") {
            c.controls.set(Instant::now());
        }
        if moving {
            tx.wake_after(Duration::from_millis(150));
        }
        let stamp = (
            (p.time() * 5.) as u64,
            moving,
            c.frames.borrow().as_ref().map_or(0, |t| t.completed()),
            c.controls.get().elapsed() < Duration::from_secs(3),
        );
        c.last.replace(Some(stamp)) != Some(stamp)
    }
    pub fn key(&self, e: &rune::KeyEvent, tx: &mut rune::Tx) -> bool {
        if e.mods.cmd || e.mods.ctrl || e.mods.alt {
            return false;
        }
        if let Self::Image(g) = self {
            match e.key {
                rune::Key::Left => g.at.set(g.adjacent(false)),
                rune::Key::Right => g.at.set(g.adjacent(true)),
                _ => return false,
            }
            return true;
        }
        let Self::Clip(c) = self else { return false };
        let p = &c.player;
        if tx.focus_within("video-volume") {
            let level = audible_volume(p);
            let value = match e.key {
                rune::Key::Home => Some(0.),
                rune::Key::End => Some(1.),
                rune::Key::Up | rune::Key::Right => Some(level + 0.05),
                rune::Key::Down | rune::Key::Left => Some(level - 0.05),
                _ => None,
            };
            if let Some(value) = value {
                set_volume(p, value);
                return true;
            }
        }
        if tx.focus_within("video-seek")
            && let Some(duration) = p.duration()
        {
            let step = if e.mods.shift { 10. } else { 1. };
            let at = match e.key {
                rune::Key::Home => Some(0.),
                rune::Key::End => Some(duration),
                rune::Key::Up | rune::Key::Right => Some(p.time() + step),
                rune::Key::Down | rune::Key::Left => Some(p.time() - step),
                rune::Key::PageUp => Some(p.time() + 10.),
                rune::Key::PageDown => Some(p.time() - 10.),
                _ => None,
            };
            if let Some(at) = at {
                p.seek(at.clamp(0., duration));
                c.controls.set(Instant::now());
                return true;
            }
        }
        match &e.key {
            rune::Key::Text(k) if k == " " || k == "k" => toggle(p),
            rune::Key::Text(k) if k == "m" => toggle_mute(p),
            rune::Key::Text(k) if k == "f" => {
                c.fullscreen.toggle(tx);
            }
            rune::Key::Text(k) if k == "c" && !c.transcript.is_empty() => {
                c.captions.set(!c.captions.get())
            }
            rune::Key::Text(k) if k == "N" => {
                if let Some(&(start, _)) = c.moments.iter().find(|(t, _)| *t > p.time() + 0.5) {
                    p.seek(start)
                }
            }
            rune::Key::Text(k) if k == "P" => {
                if let Some(&(start, _)) = c.moments.iter().rev().find(|(t, _)| *t < p.time() - 1.)
                {
                    p.seek(start)
                }
            }
            rune::Key::Up | rune::Key::Down if tx.focus_within("native-video") => {
                let level = audible_volume(p);
                set_volume(p, level + if e.key == rune::Key::Up { 0.05 } else { -0.05 });
            }
            rune::Key::Home if tx.focus_within("native-video") => p.seek(0.),
            rune::Key::End if tx.focus_within("native-video") => {
                if let Some(end) = p.duration() {
                    p.seek(end)
                }
            }
            rune::Key::Left => p.seek((p.time() - 10.).max(0.)),
            rune::Key::Right => p.seek((p.time() + 10.).min(p.duration().unwrap_or(f64::MAX))),
            _ => return false,
        }
        c.controls.set(Instant::now());
        true
    }
    pub fn inline<S: 'static>(&self, images: &Images, width: f32, full: bool) -> El {
        let Self::Clip(c) = self else { return el() };
        let p = &c.player;
        let ratio = p
            .natural_size()
            .filter(|(w, h)| *w > 0 && *h > 0)
            .map(|(w, h)| w as f32 / h as f32)
            .unwrap_or(16. / 9.);
        let mut frame = el()
            .key("native-video")
            .transition(rune::Transition::none())
            .role("group")
            .label("Video player")
            .focusable(true)
            .on_mount(|_: &mut S, tx| tx.focus_when_shown("native-video", false))
            .w_full()
            .fill(color("#000000"));
        frame = if full {
            frame.h_full()
        } else if p.is_audio() {
            frame.h(64.)
        } else {
            frame.aspect_ratio(ratio).max_h(560.)
        };
        let compact = width < 512.;
        let inset = if width >= 672. { 12. } else { 8. };
        let padding = if compact { 2. } else { 4. };
        let mute_left = inset + padding + 37.;
        let volume_bottom = inset + padding + 48.;
        let wake = c.controls.clone();
        let volume_open = c.volume_open.clone();
        let leave = c.volume_open.clone();
        frame = frame
            .on_pointer_move_local(move |_: &mut S, e, _| {
                wake.set(Instant::now());
                let from_bottom = e.h - e.y;
                let height = if volume_open.get() {
                    volume_bottom + 96.
                } else {
                    inset + padding + 36.
                };
                volume_open.set(
                    (mute_left..=mute_left + 36.).contains(&e.x)
                        && (inset..=height).contains(&from_bottom),
                );
            })
            .on_hover_change(move |_: &mut S, inside, _| {
                if !inside {
                    leave.set(false);
                }
            });
        if let PlayerState::Failed(message) = p.state() {
            return frame
                .center()
                .child(text(message).color(tone("default")).wrap());
        }
        let playback_action = match p.state() {
            PlayerState::Ended => "Replay",
            PlayerState::Playing => "Pause",
            _ => "Play",
        };
        let toggle_player = p.clone();
        let full_state = c.fullscreen.clone();
        frame = frame.child(
            el().pin(Some(0.), Some(0.), Some(0.), Some(0.))
                .label(format!("{playback_action} video"))
                .video(p, SurfaceFit::Fit)
                .on_press(move |_: &mut S| toggle(&toggle_player))
                .on_double_press_tx(move |_: &mut S, tx| {
                    full_state.toggle(tx);
                }),
        );
        let now = p.time();
        let duration = p
            .duration()
            .filter(|n| n.is_finite() && *n > 0.)
            .unwrap_or(0.);
        if c.captions.get()
            && c.transcript
                .last()
                .is_some_and(|(start, _)| now < start + 5.)
            && let Some((_, caption)) = c.transcript.iter().rev().find(|(t, _)| *t <= now)
        {
            frame = frame.child(
                row()
                    .pin(Some(6.), None, Some(6.), Some(56.))
                    .justify_center()
                    .child(
                        text(caption.clone())
                            .font(TextStyle::new(16., 500.))
                            .color(tone("default"))
                            .fill(color("#000000").alpha(0.75))
                            .px(6.)
                            .wrap(),
                    ),
            );
        }
        if p.is_playing()
            && !c.volume_focused.get()
            && c.controls.get().elapsed() > Duration::from_secs(3)
        {
            return frame;
        }
        let black = color("#000000");
        frame = frame.child(
            el().key("video-control-scrim")
                .pin(Some(0.), Some(0.), Some(0.), Some(0.))
                .linear_gradient(
                    std::f32::consts::PI,
                    [
                        (0., black.alpha(if compact { 0.55 } else { 0. })),
                        (0.18, black.alpha(if compact { 0.48 } else { 0. })),
                        (0.45, black.alpha(if compact { 0.35 } else { 0. })),
                        (0.56, black.alpha(if compact { 0.38 } else { 0.03 })),
                        (0.82, black.alpha(if compact { 0.53 } else { 0.38 })),
                        (1., black.alpha(0.60)),
                    ],
                ),
        );
        let pill = || {
            row()
                .items_center()
                .gap(1.)
                .px(padding)
                .h(36. + padding * 2.)
                .radius(22.)
                .backdrop_blur(16.)
                .fill(color("#ffffff").alpha(0.1))
                .border(1., color("#ffffff").alpha(0.08))
        };
        let mut secondary = row().items_center().gap(1.);
        if p.can_enter_picture_in_picture() {
            let pic = p.clone();
            secondary = secondary.child(
                tool(
                    images,
                    "video-pip",
                    "Picture in picture",
                    "PictureInPicture2",
                )
                .on_press(move |_: &mut S| {
                    if pic.is_picture_in_picture() {
                        pic.exit_picture_in_picture()
                    } else {
                        pic.request_picture_in_picture()
                    }
                }),
            );
        }
        let fs = c.fullscreen.clone();
        secondary = secondary.child(
            tool(
                images,
                "video-fullscreen",
                if full {
                    "Exit fullscreen"
                } else {
                    "Enter fullscreen"
                },
                if full {
                    "ExitFullscreen"
                } else {
                    "EnterFullscreen"
                },
            )
            .on_press_tx(move |_: &mut S, tx| {
                fs.toggle(tx);
            }),
        );
        let player = p.clone();
        let volume = p.clone();
        let focused = c.volume_focused.clone();
        let level = audible_volume(p);
        let mut mute = el()
            .size(36., 36.)
            .on_focus_within_change(move |_: &mut S, inside, _| focused.set(inside))
            .child(
                tool(
                    images,
                    "video-mute",
                    if level == 0. { "Unmute" } else { "Mute" },
                    if level == 0. {
                        "VolumeX"
                    } else if level < 0.5 {
                        "Volume1"
                    } else {
                        "Volume2"
                    },
                )
                .on_press(move |_: &mut S| toggle_mute(&volume)),
            );
        if c.volume_open.get() || c.volume_focused.get() {
            let volume = p.clone();
            let step = p.clone();
            let set = p.clone();
            mute = mute.child(
                el().key("video-volume")
                    .role("slider")
                    .label("Volume")
                    .focusable(true)
                    .range_value(level as f64, 0., 1.)
                    .range_step(0.05)
                    .on_step(move |_: &mut S, n, _| {
                        set_volume(&step, audible_volume(&step) + n as f32 * 0.05)
                    })
                    .on_set_value(move |_: &mut S, v, _| set_volume(&set, v as f32))
                    .on_drag(move |_: &mut S, d: &mut Drag, _| {
                        if !d.cancelled() {
                            set_volume(&volume, 1. - (d.y - 18.) / (d.h - 36.).max(1.));
                        }
                    })
                    .pin(Some(2.), None, None, Some(48.))
                    .size(32., 96.)
                    .radius(16.)
                    .backdrop_blur(16.)
                    .fill(color("#ffffff").alpha(0.1))
                    .border(1., color("#ffffff").alpha(0.08))
                    .center()
                    .child(
                        el().w(4.)
                            .h(72.)
                            .radius(2.)
                            .fill(color("#ffffff").alpha(0.3))
                            .child(
                                el().pin(Some(0.), None, None, Some(0.))
                                    .w(4.)
                                    .h(72. * level)
                                    .radius(2.)
                                    .fill(color("#ffffff")),
                            ),
                    )
                    .child(
                        el().pin(Some(10.), None, None, Some(12. + 60. * level))
                            .size(12., 12.)
                            .radius(6.)
                            .fill(color("#ffffff")),
                    ),
            );
        }
        let mut bar = pill()
            .pin(Some(inset), None, Some(inset), Some(inset))
            .child(
                tool(images, "video-play", playback_action, playback_action)
                    .on_press(move |_: &mut S| toggle(&player)),
            )
            .child(mute);
        let clock = |s: String| {
            text(s)
                .font(TextStyle::new(13., 600.))
                .color(color("#ffffff"))
        };
        let show_duration = c.show_duration.clone();
        let (display, action) = if show_duration.get() {
            (time(duration), "Show remaining time")
        } else {
            (format!("-{}", time(duration - now)), "Show duration")
        };
        bar = bar.child(clock(time(now)));
        let scrub = p.clone();
        let step = p.clone();
        let set = p.clone();
        let length = (width - 210.).max(32.);
        let mut track = el()
            .w_full()
            .h(4.)
            .radius(2.)
            .fill(color("#ffffff").alpha(0.26));
        if duration > 0. {
            track = track.child(
                el().w_frac((now / duration).clamp(0., 1.) as f32)
                    .h(4.)
                    .radius(2.)
                    .fill(color("#ffffff")),
            );
            for &(a, b) in &c.moments {
                track = track.child(
                    el().pin(Some((a / duration) as f32 * length), Some(0.), None, None)
                        .w(((b - a) / duration) as f32 * length)
                        .h(4.)
                        .fill(color("#ffbe44")),
                );
            }
        }
        let pointed = c.hover.clone();
        let leave = c.hover.clone();
        let frames = c.frames.clone();
        let source = p.source().clone();
        let wake = c.wake.clone();
        if let Some(fraction) = c.hover.get()
            && duration > 0.
        {
            let at = fraction as f64 * duration;
            let mut thumb = col()
                .w(130.)
                .gap(2.)
                .padding(3.)
                .radius(6.)
                .fill(color("#151515"))
                .items_center();
            if let Some(batch) = c.frames.borrow().as_ref() {
                let index =
                    ((fraction * batch.len() as f32) as usize).min(batch.len().saturating_sub(1));
                if let Some(image) = batch.frame(index).filter(|i| i.is_ready()) {
                    thumb = thumb.child(
                        el().size(124., 70.)
                            .pixels_fit(image.pixels(), SurfaceFit::Fit),
                    );
                }
            }
            frame = frame.child(thumb.child(clock(time(at))).pin(
                Some((85. + length * fraction - 65.).clamp(0., (width - 135.).max(0.))),
                None,
                None,
                Some(53.),
            ));
        }
        bar = bar
            .child(
                el().key("video-seek")
                    .role("slider")
                    .label("Playback position")
                    .grow(1.)
                    .min_w(20.)
                    .px(6.)
                    .h(30.)
                    .center_y()
                    .on_pointer_move_local(move |_: &mut S, e, _| {
                        pointed.set(Some(((e.x - 6.) / (e.w - 12.).max(1.)).clamp(0., 1.)));
                        if duration > 0. && frames.borrow().is_none() {
                            let count = ((duration / 2.).ceil() as usize).clamp(1, 100);
                            *frames.borrow_mut() = Some(
                                rune::Thumbnails::request(source.clone())
                                    .times((0..count).map(|i| i as f64 * duration / count as f64))
                                    .max_size(160)
                                    .waker(wake.clone())
                                    .start(),
                            );
                        }
                    })
                    .on_hover_change(move |_: &mut S, inside, _| {
                        if !inside {
                            leave.set(None)
                        }
                    })
                    .focusable(true)
                    .range_value(now, 0., duration)
                    .range_step(1.)
                    .on_step(move |_: &mut S, n, _| {
                        step.seek((step.time() + n as f64).clamp(0., duration))
                    })
                    .on_set_value(move |_: &mut S, n, _| set.seek(n.clamp(0., duration)))
                    .on_drag(move |_: &mut S, d: &mut Drag, _| {
                        let at = ((d.x - 6.) / (d.w - 12.).max(1.)).clamp(0., 1.) as f64 * duration;
                        if d.phase == Phase::Up {
                            if !d.cancelled() {
                                scrub.seek(at)
                            }
                        } else {
                            scrub.seek_fast(at)
                        }
                    })
                    .child(track),
            )
            .child(
                el().key("video-time-toggle")
                    .role("button")
                    .focusable(true)
                    .label(format!("{action}, {display}"))
                    .cursor(Cursor::Pointer)
                    .child(clock(display))
                    .on_press(move |_: &mut S| show_duration.set(!show_duration.get())),
            );
        if !c.transcript.is_empty() {
            let cap = c.captions.clone();
            bar = bar.child(
                tool(images, "video-captions", "Transcript captions", "Captions")
                    .checked(cap.get())
                    .fill(if cap.get() {
                        color("#ffffff").alpha(0.18)
                    } else {
                        rune::Color::TRANSPARENT
                    })
                    .on_press(move |_: &mut S| cap.set(!cap.get())),
            );
        }
        let speed = p.clone();
        bar = bar.child(
            tool(images, "video-settings", "Settings", "Settings").on_press_tx(
                move |_: &mut S, tx| {
                    let rates = PopupMenu::new().items(
                        ["0.5", "0.75", "1", "1.25", "1.5", "1.75", "2"].map(|r| {
                            PopupItem::new(r, format!("{r}×"))
                                .checked(r.parse::<f32>().ok() == Some(speed.rate()))
                        }),
                    );
                    let player = speed.clone();
                    tx.popup_menu(
                        PopupMenu::new().submenu("Speed", rates),
                        "video-settings",
                        move |_: &mut S, id, _| {
                            if let Some(rate) = id.and_then(|v| v.parse().ok()) {
                                player.set_rate(rate)
                            }
                        },
                    );
                },
            ),
        );
        let frame = if compact {
            frame
                .child(
                    pill()
                        .pin(None, Some(inset), Some(inset), None)
                        .child(secondary),
                )
                .child(bar)
        } else {
            frame.child(bar.child(secondary))
        };
        frame
    }
    pub fn view<S: 'static>(
        &self,
        images: &Images,
        base: &str,
        viewport: (f32, f32),
        close: impl Fn(&mut S, &mut rune::Tx) + Clone + 'static,
    ) -> El {
        let (width, height) = viewport;
        let mut panel = col()
            .key("media-overlay")
            .transition(rune::Transition::none())
            .role("dialog")
            .modal_tx(false, close.clone())
            .label("Media viewer")
            .pin(Some(0.), Some(0.), Some(0.), Some(0.))
            .fill(color("#000000"));
        match self {
            Self::Clip(_) => panel.child(self.inline::<S>(images, width, true)),
            Self::Image(g) => {
                if let Some(trigger) = &g.trigger {
                    panel = panel.focus_return(trigger.clone());
                }
                let src = &g.urls[g.at.get()];
                panel = panel
                    .fill(color("#000000").alpha(1. - 0.68 * 0.22))
                    .backdrop_blur(8.)
                    .center()
                    .child(
                        el().pin(Some(0.), Some(0.), Some(0.), Some(0.))
                            .focusable(false)
                            .label("Close image viewer")
                            .on_press_tx(close.clone()),
                    );
                let mut frame = el()
                    .key("gallery-image")
                    .instant_changes()
                    .transition(rune::Transition::none())
                    .role("image")
                    .label(format!("Image {} of {}", g.at.get() + 1, g.urls.len()));
                if let Some(image) = images.get(base, src, width.max(height))
                    && let Some([w, h]) = image.intrinsic_size()
                {
                    let fit = ((width - 32.) / w).min((height - 32.) / h).clamp(0., 1.);
                    frame = frame
                        .size(w * fit, h * fit)
                        .clip_rounded(8.)
                        .pixels_fit(image.pixels(), SurfaceFit::Fit)
                        .focusable(false)
                        .on_press(|_: &mut S| {});
                }
                panel = panel.child(frame);
                if g.urls.len() > 1 {
                    let size = if width >= 640. { 32. } else { 40. };
                    for (forward, name, glyph) in [
                        (false, "Previous image", "ChevronLeft"),
                        (true, "Next image", "GalleryNext"),
                    ] {
                        let at = g.at.clone();
                        let next = g.adjacent(forward);
                        let arrow = tool(images, name, name, glyph);
                        panel = panel.child(
                            (if forward { arrow } else { arrow.autofocus() })
                                .size(size, size)
                                .radius(size / 2.)
                                .hover_fill(color("#000000").alpha(0.7))
                                .fill(color("#000000").alpha(0.5))
                                .pin(
                                    (!forward).then_some(16.),
                                    Some((height - size) / 2.),
                                    forward.then_some(16.),
                                    None,
                                )
                                .on_press(move |_: &mut S| at.set(next)),
                        );
                    }
                }
                let original = src.clone();
                let size = if width >= 640. { 32. } else { 36. };
                let link =
                    tool(images, "gallery-original", "Open original", "ExternalLink").role("link");
                panel.child(
                    (if g.urls.len() == 1 {
                        link.autofocus()
                    } else {
                        link
                    })
                    .size(size, size)
                    .fill(color("#000000").alpha(0.5))
                    .hover_fill(color("#000000").alpha(0.7))
                    .pin(None, Some(16.), Some(16.), None)
                    .on_press_tx(move |_: &mut S, tx| {
                        let _ = tx.open_url(&original);
                    }),
                )
            }
        }
    }
}
