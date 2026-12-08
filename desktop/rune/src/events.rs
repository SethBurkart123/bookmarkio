use rune::Waker;
use std::{
    io::{BufRead, BufReader},
    sync::{
        Arc,
        atomic::{AtomicU8, Ordering},
    },
    time::Duration,
};
use url::Url;

pub const BOOKMARKS: u8 = 1;
pub const PAGES: u8 = 2;
pub const SETTINGS: u8 = 4;
pub const PLUGINS: u8 = 8;
pub const ALL: u8 = BOOKMARKS | PAGES | SETTINGS | PLUGINS;

/// Keep one event stream per window. Coalesce a burst of changes into one refresh.
#[derive(Default)]
pub struct Events(Arc<AtomicU8>);
impl Events {
    pub fn connect(&self, base: &Url, wake: Waker) {
        let url = base.join("api/events").unwrap();
        let state = Arc::downgrade(&self.0);
        std::thread::spawn(move || {
            let mut reconnect = false;
            while state.strong_count() > 0 {
                if let Ok(mut response) = ureq::get(url.as_str()).call() {
                    if reconnect && let Some(flags) = state.upgrade() {
                        flags.fetch_or(ALL, Ordering::Release);
                        wake();
                    }
                    reconnect = true;
                    for line in BufReader::new(response.body_mut().as_reader()).lines() {
                        let Ok(line) = line else { break };
                        let Some(data) = line.strip_prefix("data:") else {
                            continue;
                        };
                        let Ok(event) = serde_json::from_str::<serde_json::Value>(data) else {
                            continue;
                        };
                        let flag = match event["type"].as_str() {
                            Some("bookmark") => BOOKMARKS,
                            Some("page" | "page.deleted") => PAGES,
                            Some("account.deleted") => BOOKMARKS | SETTINGS,
                            Some("account" | "search") => SETTINGS,
                            _ => continue,
                        };
                        let Some(flags) = state.upgrade() else { return };
                        if flags.fetch_or(flag, Ordering::AcqRel) == 0 {
                            wake();
                        }
                    }
                }
                std::thread::sleep(Duration::from_secs(3));
            }
        });
    }
    pub fn pending(&self) -> bool {
        self.0.load(Ordering::Acquire) != 0
    }
    pub fn take(&self) -> u8 {
        self.0.swap(0, Ordering::AcqRel)
    }
}
