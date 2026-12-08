#[path = "http_images.rs"]
mod http_images;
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

/// Rune loads local bytes. Use a small HTTP worker pool for server media and remote thumbnails.
pub struct Images {
    cache: Arc<ImageCache>,
    icons: Mutex<HashMap<(String, u32), Image>>,
    entries: Arc<Mutex<HashMap<ImageKey, Entry>>>,
    pending: mpsc::SyncSender<String>,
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
        let (pending, receiver) = mpsc::sync_channel::<String>(128);
        let receiver = Arc::new(Mutex::new(receiver));
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(15)))
            .build()
            .into();
        let http = Arc::new(http_images::HttpImages::default());
        for _ in 0..8 {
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
                loop {
                    let request = receiver.lock().unwrap().recv();
                    let Ok(url) = request else { return };
                    let bytes = http.fetch(&agent, &url).map(Arc::<[u8]>::from);
                    let mut entries = entries.lock().unwrap();
                    // One response supplies every size requested while the download was in flight.
                    for ((_, size), entry) in entries
                        .iter_mut()
                        .filter(|((key, _), e)| key == &url && matches!(e, Entry::Loading))
                    {
                        let now = Instant::now();
                        *entry = match &bytes {
                            Some(data) => {
                                Entry::Ready(now, cache.load_scaled(data.clone(), *size as f32, 1.))
                            }
                            None => Entry::Failed(now),
                        };
                    }
                    drop(entries);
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
        let in_flight = entries
            .iter()
            .any(|((url, _), e)| url == &key.0 && matches!(e, Entry::Loading));
        if in_flight || self.pending.try_send(key.0.clone()).is_ok() {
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
