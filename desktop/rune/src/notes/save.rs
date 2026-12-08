use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::PathBuf;
use std::sync::{Condvar, LazyLock, Mutex};
use std::time::{Duration, Instant};

const DEBOUNCE: Duration = Duration::from_millis(400);
const RETRY: Duration = Duration::from_secs(4);

#[derive(Clone, Default, Serialize, Deserialize)]
struct Journal {
    base: Map<String, Value>,
    fields: Map<String, Value>,
}
#[derive(Clone)]
struct Draft {
    journal: Journal,
    due: Instant,
    error: Option<String>,
}

static QUEUE: LazyLock<(Mutex<HashMap<String, Draft>>, Condvar)> = LazyLock::new(|| {
    std::thread::spawn(worker);
    (Mutex::new(HashMap::new()), Condvar::new())
});

pub fn schedule(url: &str, field: &str, value: &str, previous: &str) {
    let (queue, wake) = &*QUEUE;
    let mut queue = queue.lock().unwrap();
    let due = Instant::now() + DEBOUNCE;
    let draft = queue.entry(url.into()).or_insert_with(|| Draft {
        journal: Journal::default(),
        due,
        error: None,
    });
    draft
        .journal
        .base
        .entry(field)
        .or_insert_with(|| previous.into());
    draft.journal.fields.insert(
        field.into(),
        if field == "icon" && value.is_empty() {
            Value::Null
        } else {
            value.into()
        },
    );
    draft.due = due;
    wake.notify_one();
}

fn journal_path(url: &str) -> Option<PathBuf> {
    let home = std::env::var_os("BOOKMARKEST_HOME")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .map(|p| PathBuf::from(p).join("Library/Application Support/bookmarkest"))
        })?;
    let mut h = DefaultHasher::new();
    url.hash(&mut h);
    Some(
        home.join("native-note-drafts")
            .join(format!("{:016x}.json", h.finish())),
    )
}
fn persist(url: &str, journal: &Journal) {
    let Some(path) = journal_path(url) else {
        return;
    };
    if std::fs::create_dir_all(path.parent().unwrap()).is_err() {
        return;
    }
    let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
    let Ok(file) = std::fs::File::create(&tmp) else {
        return;
    };
    if serde_json::to_writer(&file, journal).is_ok() && file.sync_all().is_ok() {
        let _ = std::fs::rename(tmp, path);
    }
}
pub fn recover(url: &str, remote: &[(&str, &str)]) {
    let Some(path) = journal_path(url) else {
        return;
    };
    let Some(journal) = std::fs::File::open(&path)
        .ok()
        .and_then(|file| serde_json::from_reader::<_, Journal>(file).ok())
    else {
        return;
    };
    if QUEUE.0.lock().unwrap().contains_key(url) {
        return;
    }
    let mut replay = false;
    for &(field, base) in remote {
        if journal.base.get(field).and_then(Value::as_str) == Some(base) {
            if let Some(value) = journal.fields.get(field) {
                schedule(url, field, value.as_str().unwrap_or(""), base);
                replay = true;
            }
        }
    }
    if !replay {
        let _ = std::fs::remove_file(path);
    }
}

pub fn overlay(url: &str, field: &str, remote: &str) -> String {
    QUEUE
        .0
        .lock()
        .unwrap()
        .get(url)
        .and_then(|v| v.journal.fields.get(field))
        .map(|v| v.as_str().unwrap_or(""))
        .unwrap_or(remote)
        .to_owned()
}

pub fn error(url: &str) -> Option<String> {
    QUEUE
        .0
        .lock()
        .unwrap()
        .get(url)
        .and_then(|d| d.error.clone())
}

fn worker() {
    let (queue, wake) = &*QUEUE;
    loop {
        let (url, draft) = {
            let mut drafts = queue.lock().unwrap();
            loop {
                if let Some((url, draft)) = drafts.iter().min_by_key(|(_, d)| d.due) {
                    if let Some(wait) = draft.due.checked_duration_since(Instant::now()) {
                        drafts = wake.wait_timeout(drafts, wait).unwrap().0;
                    } else {
                        persist(url, &draft.journal);
                        break (url.clone(), draft.clone());
                    }
                } else {
                    drafts = wake.wait(drafts).unwrap();
                }
            }
        };
        let result = ureq::patch(&url)
            .config()
            .timeout_global(Some(RETRY))
            .build()
            .send_json(&draft.journal.fields);
        let mut drafts = queue.lock().unwrap();
        if let Some(current) = drafts.get_mut(&url) {
            match result {
                Ok(_) => {
                    for (field, value) in draft.journal.fields {
                        if current.journal.fields.get(&field) == Some(&value) {
                            current.journal.fields.remove(&field);
                            current.journal.base.remove(&field);
                        } else {
                            current.journal.base.insert(field, value);
                        }
                    }
                    current.error = None;
                    if current.journal.fields.is_empty() {
                        drafts.remove(&url);
                        if let Some(path) = journal_path(&url) {
                            let _ = std::fs::remove_file(path);
                        }
                    }
                }
                Err(ureq::Error::StatusCode(404)) => {
                    drafts.remove(&url);
                    if let Some(path) = journal_path(&url) {
                        let _ = std::fs::remove_file(path);
                    }
                }
                Err(err) => {
                    current.error = Some(format!("Couldn’t save this page. Retrying. {err}"));
                    current.due = Instant::now() + RETRY;
                    persist(&url, &current.journal);
                }
            }
        }
        wake.notify_all();
    }
}

pub fn flush() {
    let Some((queue, wake)) = LazyLock::get(&QUEUE) else {
        return;
    };
    let mut drafts = queue.lock().unwrap();
    for (url, draft) in drafts.iter_mut() {
        persist(url, &draft.journal);
        draft.due = Instant::now();
    }
    wake.notify_all();
    let _ = wake
        .wait_timeout_while(drafts, RETRY, |d| !d.is_empty())
        .unwrap();
}
