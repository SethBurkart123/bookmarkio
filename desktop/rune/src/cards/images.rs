use rune::{Image, ImageCache, Waker};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

enum Entry {
    Loading,
    Ready(Instant, Image),
    Failed(Instant),
}
type ImageKey = (String, u32);

struct Request {
    key: ImageKey,
}

/// Rune loads local bytes. Use a small HTTP worker pool for server media and remote thumbnails.
pub struct Images {
    cache: Arc<ImageCache>,
    icons: Mutex<HashMap<(String, u32), Image>>,
    entries: Arc<Mutex<HashMap<ImageKey, Entry>>>,
    pending: mpsc::SyncSender<Request>,
    changed: Arc<AtomicBool>,
}

impl Images {
    pub fn new(wake: Waker) -> Self {
        let changed = Arc::new(AtomicBool::new(false));
        let cache = Arc::new(ImageCache::new({
            let changed = changed.clone();
            let wake = wake.clone();
            Arc::new(move || {
                changed.store(true, Ordering::Release);
                wake();
            })
        }));
        let entries = Arc::new(Mutex::new(HashMap::new()));
        let (pending, receiver) = mpsc::sync_channel::<Request>(128);
        let receiver = Arc::new(Mutex::new(receiver));
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(15)))
            .build()
            .into();
        for _ in 0..4 {
            let (receiver, cache, entries, wake, agent) = (
                receiver.clone(),
                cache.clone(),
                entries.clone(),
                wake.clone(),
                agent.clone(),
            );
            let changed = changed.clone();
            std::thread::spawn(move || {
                loop {
                    let request = receiver.lock().unwrap().recv();
                    let Ok(req) = request else { return };
                    let image = agent
                        .get(&req.key.0)
                        .call()
                        .ok()
                        .and_then(|mut response| {
                            response
                                .body_mut()
                                .with_config()
                                .limit(24 * 1024 * 1024)
                                .read_to_vec()
                                .ok()
                        })
                        .map(|bytes| cache.load_scaled(bytes, req.key.1 as f32, 1.));
                    let now = Instant::now();
                    let done = match image {
                        Some(image) => Entry::Ready(now, image),
                        None => Entry::Failed(now),
                    };
                    entries.lock().unwrap().insert(req.key, done);
                    changed.store(true, Ordering::Release);
                    wake();
                }
            });
        }
        Self {
            cache,
            icons: Mutex::default(),
            entries,
            pending,
            changed,
        }
    }

    pub fn take_changed(&self) -> bool {
        self.changed.swap(false, Ordering::AcqRel)
    }

    pub fn get(&self, base: &str, source: &str, size: f32, scale: f32) -> Option<Image> {
        let url = http_url(base, source)?;
        let pixels = ((size * scale).ceil().clamp(1., 4096.) as u32).next_power_of_two();
        let key = (url, pixels);
        let mut entries = self.entries.lock().unwrap();
        match entries.get_mut(&key) {
            Some(Entry::Loading) => return None,
            Some(Entry::Ready(last, image)) => {
                *last = Instant::now();
                return Some(image.clone());
            }
            Some(Entry::Failed(at)) if at.elapsed() < Duration::from_secs(60) => return None,
            _ => {}
        }
        if entries.len() >= 256 {
            let oldest = entries
                .iter()
                .filter_map(|(key, entry)| match entry {
                    Entry::Loading => None,
                    Entry::Ready(time, _) | Entry::Failed(time) => Some((key, *time)),
                })
                .min_by_key(|(_, time)| *time)
                .map(|(key, _)| key.clone());
            if let Some(key) = oldest {
                entries.remove(&key);
            }
        }
        if self.pending.try_send(Request { key: key.clone() }).is_ok() {
            entries.insert(key, Entry::Loading);
        }
        None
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
    pub(crate) fn svg(&self, svg: &str, size: f32, scale: f32) -> Image {
        let key = (svg.to_owned(), (size * scale).ceil() as u32);
        let mut icons = self.icons.lock().unwrap();
        if icons.len() >= 256 && !icons.contains_key(&key) {
            icons.clear();
        }
        icons
            .entry(key)
            .or_insert_with(|| self.cache.svg(svg.as_bytes(), size, scale))
            .clone()
    }
}
