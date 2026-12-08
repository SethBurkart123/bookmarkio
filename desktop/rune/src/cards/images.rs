#[path = "http_images.rs"]
mod http_images;
use rune::{Image, ImageCache, Waker};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

enum Entry {
    Queued { frame: u64, first: Instant },
    Fetching(usize),
    Ready(Instant, Image),
    Failed(Instant),
}
type ImageKey = (String, u32);

// Reuse the thumbnail already drawn in the list while its detail-sized image decodes.
fn preview(entries: &HashMap<ImageKey, Entry>, mut key: ImageKey) -> Option<Image> {
    while key.1 > 1 {
        key.1 /= 2;
        if let Some(Entry::Ready(_, image)) = entries.get(&key)
            && image.is_ready()
            && image.error().is_none()
        {
            return Some(image.clone());
        }
    }
    None
}

/// Rune loads local bytes. Use a small HTTP worker pool for server media and remote thumbnails.
pub struct Images {
    pub scale: std::cell::Cell<f32>,
    cache: Arc<ImageCache>,
    icons: Mutex<HashMap<(String, u32), Image>>,
    entries: Arc<Mutex<HashMap<ImageKey, Entry>>>,
    pending: mpsc::SyncSender<()>,
    started: Instant,
    changed: Arc<AtomicBool>,
}

impl Images {
    pub fn new(wake: Waker) -> Self {
        let changed = Arc::new(AtomicBool::new(false));
        let cache = Arc::new(ImageCache::new({
            let changed = changed.clone();
            let wake = wake.clone();
            Arc::new(move || {
                if !changed.swap(true, Ordering::AcqRel) {
                    wake();
                }
            })
        }));
        let entries = Arc::new(Mutex::new(HashMap::new()));
        let (pending, receiver) = mpsc::sync_channel::<()>(8);
        let receiver = Arc::new(Mutex::new(receiver));
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(15)))
            .build()
            .into();
        let http = Arc::new(http_images::HttpImages::default());
        for worker in 0..8 {
            let http = http.clone();
            let (receiver, cache, entries, wake, agent) = (
                receiver.clone(),
                cache.clone(),
                entries.clone(),
                wake.clone(),
                agent.clone(),
            );
            let changed = changed.clone();
            std::thread::spawn(move || {
                while { receiver.lock().unwrap().recv() }.is_ok() {
                    loop {
                        let url = {
                            let mut entries = entries.lock().unwrap();
                            // Finish images in the current viewport first, in original request order.
                            let next = entries
                                .iter()
                                .filter_map(|((url, _), entry)| match entry {
                                    Entry::Queued { frame, first } => {
                                        Some((*frame, std::cmp::Reverse(*first), url))
                                    }
                                    _ => None,
                                })
                                .max()
                                .map(|(_, _, url)| String::clone(url));
                            let Some(url) = next else { break };
                            for ((source, _), entry) in entries.iter_mut() {
                                if source == &url && matches!(entry, Entry::Queued { .. }) {
                                    *entry = Entry::Fetching(worker);
                                }
                            }
                            url
                        };
                        let bytes = http.fetch(&agent, &url).map(Arc::<[u8]>::from);
                        loop {
                            let size = entries.lock().unwrap().iter().find_map(
                                |((source, size), entry)| {
                                    (source == &url && matches!(entry, Entry::Fetching(owner) if *owner == worker))
                                        .then_some(*size)
                                },
                            );
                            let Some(size) = size else { break };
                            // Hashing large attachments in load_scaled must not hold the UI's lookup lock.
                            let now = Instant::now();
                            let result = match &bytes {
                                Some(data) => Entry::Ready(
                                    now,
                                    cache.load_scaled(data.clone(), size as f32, 1.),
                                ),
                                None => Entry::Failed(now),
                            };
                            entries.lock().unwrap().insert((url.clone(), size), result);
                        }
                        if !changed.swap(true, Ordering::AcqRel) {
                            wake();
                        }
                    }
                }
            });
        }
        Self {
            scale: std::cell::Cell::new(1.),
            cache,
            icons: Mutex::default(),
            entries,
            pending,
            started: Instant::now(),
            changed,
        }
    }

    pub fn take_changed(&self) -> bool {
        self.changed.swap(false, Ordering::AcqRel)
    }

    pub fn get(&self, base: &str, source: &str, size: f32) -> Option<Image> {
        let url = http_url(base, source)?;
        let pixels = ((size * self.scale.get()).ceil().clamp(1., 4096.) as u32).next_power_of_two();
        let key = (url, pixels);
        let mut entries = self.entries.lock().unwrap();
        // Virtual rows can be rebuilt by scrolling without rebuilding the root view.
        let frame = (self.started.elapsed().as_millis() / 16) as u64;
        match entries.get_mut(&key) {
            Some(Entry::Queued { frame: last, .. }) => {
                *last = frame;
                return preview(&entries, key);
            }
            Some(Entry::Fetching(_)) => return preview(&entries, key),
            Some(Entry::Ready(last, image)) => {
                *last = Instant::now();
                let exact = image.clone();
                return if exact.is_ready() {
                    Some(exact)
                } else {
                    preview(&entries, key).or(Some(exact))
                };
            }
            Some(Entry::Failed(at)) if at.elapsed() < Duration::from_secs(60) => return None,
            _ => {}
        }
        if entries.len() >= 256 {
            let oldest = entries
                .iter()
                .filter_map(|(key, entry)| match entry {
                    Entry::Fetching(_) => None,
                    Entry::Queued { frame: last, first } => {
                        (*last < frame).then_some((key, *first))
                    }
                    Entry::Ready(time, _) | Entry::Failed(time) => Some((key, *time)),
                })
                .min_by_key(|(_, time)| *time)
                .map(|(key, _)| key.clone());
            if let Some(key) = oldest {
                entries.remove(&key);
            } else {
                return None;
            }
        }
        let in_flight = entries.iter().find_map(|((url, _), e)| match e {
            Entry::Fetching(owner) if url == &key.0 => Some(*owner),
            _ => None,
        });
        let placeholder = preview(&entries, key.clone());
        entries.insert(
            key,
            if let Some(owner) = in_flight {
                Entry::Fetching(owner)
            } else {
                Entry::Queued {
                    frame,
                    first: Instant::now(),
                }
            },
        );
        if in_flight.is_none() {
            let _ = self.pending.try_send(());
        }
        placeholder
    }
}

pub(super) fn http_url(base: &str, src: &str) -> Option<String> {
    if src.starts_with("https://") || src.starts_with("http://") {
        Some(src.into())
    } else if src.starts_with('/') && !src.starts_with("//") {
        Some(format!("{}{src}", base.trim_end_matches('/')))
    } else {
        None
    }
}

impl Images {
    pub(crate) fn png_thumbnail(&self, bytes: Arc<[u8]>) -> Image {
        self.cache.load_scaled(bytes, 40., self.scale.get())
    }

    pub(crate) fn file_thumbnail(&self, path: &std::path::Path) -> Image {
        self.cache.file_scaled(path, 40., self.scale.get())
    }

    pub(crate) fn svg(&self, svg: &str, size: f32) -> Image {
        let key = (svg.to_owned(), (size * self.scale.get()).ceil() as u32);
        let mut icons = self.icons.lock().unwrap();
        if icons.len() >= 256 && !icons.contains_key(&key) {
            icons.clear();
        }
        icons
            .entry(key)
            .or_insert_with(|| self.cache.svg(svg.as_bytes(), size, self.scale.get()))
            .clone()
    }
}
