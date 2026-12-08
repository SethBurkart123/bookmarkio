use rune::Waker;
use serde_json::Value;
use std::{
    io::{BufRead, BufReader},
    sync::{
        Arc, Mutex,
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
pub struct Events(Arc<AtomicU8>, Arc<Mutex<Vec<Value>>>);
impl Events {
    pub fn connect(&self, base: &Url, wake: Waker) {
        let url = base.join("api/events").unwrap();
        let accounts_url = base.join("api/accounts").unwrap();
        let accounts = Arc::clone(&self.1);
        let state = Arc::downgrade(&self.0);
        std::thread::spawn(move || {
            let mut reconnect = false;
            while state.strong_count() > 0 {
                if let Ok(mut response) = ureq::get(url.as_str()).call() {
                    if let Ok(Value::Array(snapshot)) = crate::get(accounts_url.clone()) {
                        *accounts.lock().unwrap() = snapshot;
                        if let Some(flags) = state.upgrade() {
                            flags.fetch_or(SETTINGS, Ordering::Release);
                        }
                        wake();
                    }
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
                            Some("plugins") => PLUGINS | SETTINGS,
                            Some("bookmark") => BOOKMARKS,
                            Some("page" | "page.deleted") => PAGES,
                            Some("account.deleted") => {
                                accounts.lock().unwrap().retain(|a| a["id"] != event["id"]);
                                BOOKMARKS | SETTINGS
                            }
                            Some("account") => {
                                let update = &event["account"];
                                let mut items = accounts.lock().unwrap();
                                if let Some(a) = items.iter_mut().find(|a| a["id"] == update["id"])
                                {
                                    *a = update.clone();
                                } else {
                                    items.push(update.clone());
                                }
                                SETTINGS
                            }
                            Some("search") => SETTINGS,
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
    pub fn accounts(&self) -> std::sync::MutexGuard<'_, Vec<Value>> {
        self.1.lock().unwrap()
    }
    pub fn pending(&self) -> bool {
        self.0.load(Ordering::Acquire) != 0
    }
    pub fn take(&self) -> u8 {
        self.0.swap(0, Ordering::AcqRel)
    }
}
