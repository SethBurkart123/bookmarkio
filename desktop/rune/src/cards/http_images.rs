//! Cache original response bytes so every thumbnail size shares HTTP freshness and validators.
use http_cache_semantics::{AfterResponse, BeforeRequest, CacheOptions, CachePolicy};
use rusqlite::{Connection, params};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant, SystemTime},
};
use ureq::{ResponseExt, http::Request};

const MAX_BODY: u64 = 24 * 1024 * 1024;
const MAX_CACHE: i64 = 256 * 1024 * 1024;

#[derive(Default)]
pub(super) struct HttpImages {
    retry_after: Mutex<HashMap<String, Instant>>,
    database: OnceLock<Option<Mutex<Connection>>>,
}
impl HttpImages {
    fn db(&self) -> Option<&Mutex<Connection>> {
        self.database.get_or_init(|| {
            let root = cache_dir()?;
            std::fs::create_dir_all(&root).ok()?;
            let path = root.join("native-images.sqlite");
            let db = Connection::open(&path).ok()?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).ok()?;
            }
            db.execute_batch(
                "PRAGMA journal_mode=WAL;
                 PRAGMA synchronous=NORMAL;
                 CREATE TABLE IF NOT EXISTS images(
                    url TEXT PRIMARY KEY, policy BLOB NOT NULL, body BLOB NOT NULL, touched INTEGER NOT NULL
                 );
                 CREATE INDEX IF NOT EXISTS images_touched ON images(touched);"
            ).ok()?;
            Some(Mutex::new(db))
        }).as_ref()
    }
    fn cached(&self, url: &str) -> Option<(CachePolicy, Vec<u8>)> {
        let db = self.db()?.lock().ok()?;
        let (policy, bytes): (Vec<u8>, Vec<u8>) = db
            .query_row("SELECT policy,body FROM images WHERE url=?", [url], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .ok()?;
        let _ = db.execute(
            "UPDATE images SET touched=unixepoch() WHERE url=? AND touched<unixepoch()-60",
            [url],
        );
        Some((serde_json::from_slice(&policy).ok()?, bytes))
    }
    fn store(&self, url: &str, policy: &CachePolicy, bytes: Option<&[u8]>) {
        let Some(mut db) = self.db().and_then(|db| db.lock().ok()) else {
            return;
        };
        if !policy.is_storable() {
            let _ = db.execute("DELETE FROM images WHERE url=?", [url]);
            return;
        }
        let Ok(policy) = serde_json::to_vec(policy) else {
            return;
        };
        if let Some(bytes) = bytes {
            let Ok(tx) = db.transaction() else { return };
            if tx
                .execute(
                    "INSERT OR REPLACE INTO images VALUES(?,?,?,unixepoch())",
                    params![url, policy, bytes],
                )
                .is_err()
            {
                return;
            }
            let used: i64 = tx.query_row("SELECT (page_count-freelist_count)*page_size FROM pragma_page_count,pragma_freelist_count,pragma_page_size", [], |r| r.get(0)).unwrap_or(0);
            if used > MAX_CACHE {
                // Evict in batches; the next inserts reuse the freed SQLite pages.
                let _ = tx.execute(
                    "DELETE FROM images WHERE rowid IN (
                        SELECT rowid FROM (
                            SELECT rowid,sum(length(body)) OVER (ORDER BY touched DESC,rowid DESC) AS total FROM images
                        ) WHERE total>?
                    )", [MAX_CACHE * 3 / 4]
                );
            }
            let _ = tx.commit();
        } else {
            let _ = db.execute(
                "UPDATE images SET policy=?,touched=unixepoch() WHERE url=?",
                params![policy, url],
            );
        }
    }
    pub(super) fn fetch(&self, agent: &ureq::Agent, url: &str) -> Option<Vec<u8>> {
        let original = Request::get(url).body(()).ok()?;
        let cached = self.cached(url);
        let request = match cached
            .as_ref()
            .map(|(p, _)| p.before_request(&original, SystemTime::now()))
        {
            Some(BeforeRequest::Fresh(_)) => return cached.map(|(_, body)| body),
            Some(BeforeRequest::Stale { request, .. }) => Request::from_parts(request, ()),
            None => original.clone(),
        };
        if self
            .retry_after
            .lock()
            .ok()?
            .get(url)
            .is_some_and(|until| *until > Instant::now())
        {
            return None;
        }
        let mut response = agent.run(request.clone()).ok()?;
        if matches!(response.status().as_u16(), 502..=504)
            && !response.headers().contains_key("retry-after")
        {
            drop(response);
            std::thread::sleep(std::time::Duration::from_millis(250));
            response = agent.run(request.clone()).ok()?;
        }
        let now = SystemTime::now();
        if response.status().as_u16() == 304 {
            let (old, bytes) = cached?;
            if let AfterResponse::NotModified(policy, _) =
                old.after_response(&request, &response, now)
            {
                self.store(url, &policy, None);
                return Some(bytes);
            }
            return None;
        }
        if matches!(response.status().as_u16(), 429 | 503)
            && let Some(value) = response
                .headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok())
            && let Some(delay) = retry_delay(value, now)
            && let Some(until) = Instant::now().checked_add(delay)
        {
            let mut waits = self.retry_after.lock().ok()?;
            waits.retain(|_, until| *until > Instant::now());
            waits.insert(url.to_owned(), until);
        }
        if !response.status().is_success() {
            return None;
        }
        let bytes = response
            .body_mut()
            .with_config()
            .limit(MAX_BODY)
            .read_to_vec()
            .ok()?;
        // A redirected target's cache lifetime doesn't describe the redirect itself.
        if original.uri() == response.get_uri() {
            let policy = CachePolicy::new_options(
                &original,
                &response,
                now,
                CacheOptions {
                    shared: false,
                    ..Default::default()
                },
            );
            self.store(url, &policy, Some(&bytes));
        }
        Some(bytes)
    }
}

fn retry_delay(value: &str, now: SystemTime) -> Option<Duration> {
    if let Ok(seconds) = value.parse::<u64>() {
        return Some(Duration::from_secs(seconds));
    }
    let date =
        time::OffsetDateTime::parse(value, &time::format_description::well_known::Rfc2822).ok()?;
    SystemTime::from(date).duration_since(now).ok()
}

fn cache_dir() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("BOOKMARKEST_CACHE") {
        return Some(path.into());
    }
    let home = PathBuf::from(std::env::var_os("HOME")?);
    let root = if cfg!(target_os = "macos") {
        home.join("Library/Caches")
    } else {
        std::env::var_os("XDG_CACHE_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".cache"))
    };
    Some(root.join("bookmarkio"))
}
