use rune::{Latest, Waker};
use serde_json::Value;
use std::{collections::BTreeMap, ops::Range, time::Duration};
use url::Url;

#[derive(Clone, Debug)]
pub struct Reference {
    pub at: Range<usize>,
    pub page: bool,
    pub embed: bool,
    pub compact: bool,
    pub id: String,
    pub creator: Option<(String, String)>,
}

impl Reference {
    pub fn key(&self) -> (bool, String) {
        (self.page, self.id.clone())
    }
}

pub fn references(text: &str, code: &[Range<usize>]) -> Vec<Reference> {
    let mut result = Vec::new();
    for (i, _) in text.match_indices("[[") {
        if code.iter().any(|range| range.contains(&i)) {
            continue;
        }
        let Some((kind, tail)) = text[i + 2..].split_once(':') else {
            continue;
        };
        if !matches!(kind, "page" | "bookmark" | "creator") {
            continue;
        }
        let Some((payload, _)) = tail.split_once("]]") else {
            continue;
        };
        let (id, compact) = payload
            .strip_suffix("|compact")
            .map_or((payload, false), |id| (id, true));
        if id.is_empty()
            || id.len() > 512
            || id.contains(['[', ']', '|'])
            || id.contains(char::is_whitespace)
        {
            continue;
        }
        let id = url::form_urlencoded::parse(
            format!("id={}", id.replace('+', "%2B").replace('&', "%26")).as_bytes(),
        )
        .next()
        .unwrap()
        .1
        .into_owned();
        let creator = if kind == "creator" {
            let Some((p, author)) = id.split_once(':') else {
                continue;
            };
            Some((p.to_owned(), author.to_owned()))
        } else {
            None
        };
        let embed = kind == "bookmark" && text[..i].ends_with('!');
        let end = i + 2 + kind.len() + 1 + payload.len() + 2;
        result.push(Reference {
            at: i - usize::from(embed)..end,
            page: kind == "page",
            embed,
            compact,
            creator,
            id,
        });
    }
    result
}

pub(super) fn read(url: Url) -> Option<Value> {
    ureq::get(url.as_str())
        .config()
        .timeout_global(Some(Duration::from_secs(6)))
        .build()
        .call()
        .ok()?
        .body_mut()
        .with_config()
        .limit(8 << 20)
        .read_json()
        .ok()
}

type Records = BTreeMap<(bool, String), Value>;
#[derive(Default)]
pub struct References {
    pub in_text: Vec<Reference>,
    pub records: Records,
    fetch: Latest<Records>,
    search: Latest<Vec<(bool, Value)>>,
    query: Option<String>,
    pub hits: Vec<(bool, Value)>,
}

impl References {
    pub fn wake(&self, wake: Waker) {
        self.fetch.set_waker(wake.clone());
        self.search.set_waker(wake);
    }
    pub fn load(&self, base: &str) {
        let missing: Vec<_> = self
            .in_text
            .iter()
            .filter(|r| r.creator.is_none())
            .map(Reference::key)
            .filter(|key| !self.records.contains_key(key))
            .collect();
        if missing.is_empty() {
            return;
        }
        let Ok(base) = Url::parse(base) else { return };
        self.fetch.request_if_changed(&missing, move |keys| {
            let mut result = BTreeMap::new();
            for key in keys {
                if result.contains_key(&key) {
                    continue;
                }
                let mut url = base
                    .join(if key.0 {
                        "/api/pages/"
                    } else {
                        "/api/bookmarks/"
                    })
                    .unwrap();
                url.path_segments_mut().unwrap().pop_if_empty().push(&key.1);
                if !key.0 {
                    url.set_query(Some("format=native&view=card"));
                }
                result.insert(key, read(url).unwrap_or(Value::Null));
            }
            result
        });
    }
    pub fn search(&mut self, base: &str, query: Option<&str>) {
        if self.query.as_deref() == query {
            return;
        }
        self.query = query.map(str::to_owned);
        self.hits.clear();
        let Some(query) = query else {
            self.search.cancel();
            return;
        };
        let Ok(base) = Url::parse(base) else { return };
        self.search.request(query.to_owned(), move |q| {
            let mut hits = Vec::new();
            if !q.trim().is_empty() {
                let words = q.to_lowercase();
                let open = base.path_segments().and_then(|mut parts| parts.next_back());
                if let Some(Value::Array(items)) = read(base.join("/api/pages").unwrap()) {
                    hits.extend(
                        items
                            .into_iter()
                            .filter(|page| {
                                let title = page["title"].as_str().unwrap_or("").to_lowercase();
                                page["kind"].is_null()
                                    && page["id"].as_str() != open
                                    && words.split_whitespace().all(|w| title.contains(w))
                            })
                            .take(6)
                            .map(|v| (true, v)),
                    );
                }
            }
            let mut bookmarks = base.join("/api/bookmarks").unwrap();
            bookmarks
                .query_pairs_mut()
                .append_pair("q", &q)
                .append_pair("limit", "8")
                .append_pair("format", "native");
            if let Some(Value::Array(items)) = read(bookmarks) {
                hits.extend(items.into_iter().map(|v| (false, v)));
            }
            if !q.trim().is_empty() {
                let mut creators = base.join("/api/creators").unwrap();
                creators
                    .query_pairs_mut()
                    .append_pair("q", &q)
                    .append_pair("limit", "4");
                if let Some(Value::Array(items)) = read(creators) {
                    hits.extend(items.into_iter().map(|v| (false, v)));
                }
            }
            hits
        });
    }
    pub fn poll(&mut self) -> bool {
        let mut dirty = false;
        if let Some(records) = self.fetch.take() {
            self.records.extend(records);
            dirty = true;
        }
        if let Some(hits) = self.search.take() {
            self.hits = hits;
            dirty = true;
        }
        dirty
    }
}

pub fn label(value: &Value) -> String {
    ["title", "text", "url", "author"]
        .into_iter()
        .filter_map(|k| value[k].as_str())
        .find(|v| !v.is_empty())
        .unwrap_or("Untitled")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub(super) fn bookmark_from_url(
    base: &str,
    input: &str,
    save: bool,
) -> Result<Option<String>, String> {
    let list = Url::parse(base)
        .and_then(|u| u.join("/api/bookmarks"))
        .map_err(|e| e.to_string())?;
    let mut lookup = list.clone();
    lookup
        .query_pairs_mut()
        .append_pair("url", input)
        .append_pair("limit", "1");
    let rows = read(lookup).ok_or("Couldn’t look up the bookmark")?;
    if let Some(id) = rows
        .as_array()
        .into_iter()
        .flatten()
        .find(|v| v["url"] == input)
        .and_then(|v| v["id"].as_str())
    {
        return Ok(Some(id.to_owned()));
    }
    if !save {
        return Ok(None);
    }
    let record: Value = ureq::post(list.as_str())
        .send_json(serde_json::json!({"url":input}))
        .map_err(|e| e.to_string())?
        .body_mut()
        .read_json()
        .map_err(|e| e.to_string())?;
    Ok(record["id"].as_str().map(str::to_owned))
}
