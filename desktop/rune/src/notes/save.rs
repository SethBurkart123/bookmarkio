use serde_json::{Map, Value};
use std::collections::HashMap;
use std::sync::{Condvar, LazyLock, Mutex};
use std::time::{Duration, Instant};

const DEBOUNCE: Duration = Duration::from_millis(400);
const RETRY: Duration = Duration::from_secs(4);

#[derive(Clone)]
struct Draft {
    fields: Map<String, Value>,
    due: Instant,
    version: u64,
    error: Option<String>,
}

static QUEUE: LazyLock<(Mutex<HashMap<String, Draft>>, Condvar)> = LazyLock::new(|| {
    std::thread::spawn(worker);
    (Mutex::new(HashMap::new()), Condvar::new())
});

pub fn schedule(url: &str, field: &str, value: &str) {
    let (queue, wake) = &*QUEUE;
    let mut queue = queue.lock().unwrap();
    let due = Instant::now() + DEBOUNCE;
    let draft = queue.entry(url.into()).or_insert_with(|| Draft {
        fields: Map::new(),
        due,
        version: 0,
        error: None,
    });
    draft.fields.insert(field.into(), value.into());
    draft.version += 1;
    draft.due = due;
    wake.notify_one();
}

pub fn overlay(url: &str, field: &str, remote: &str) -> String {
    QUEUE
        .0
        .lock()
        .unwrap()
        .get(url)
        .and_then(|v| v.fields.get(field))
        .and_then(Value::as_str)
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
            .send_json(&draft.fields);
        let mut drafts = queue.lock().unwrap();
        if let Some(current) = drafts.get_mut(&url).filter(|c| c.version == draft.version) {
            match result {
                Ok(_) => {
                    drafts.remove(&url);
                }
                Err(err) => {
                    current.error = Some(format!("Couldn’t save this page. Retrying. {err}"));
                    current.due = Instant::now() + RETRY;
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
    for draft in drafts.values_mut() {
        draft.due = Instant::now();
    }
    wake.notify_all();
    let _ = wake
        .wait_timeout_while(drafts, RETRY, |d| !d.is_empty())
        .unwrap();
}
