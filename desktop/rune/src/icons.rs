use super::*;
use std::collections::HashMap;
use std::sync::LazyLock;
static ICONS: LazyLock<HashMap<String, String>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../assets/icons.json")).expect("bundled icons")
});
pub fn icon(s: &State, name: &str) -> El {
    glyph(s.images.as_ref(), name)
}
pub fn glyph(images: Option<&cards::Images>, name: &str) -> El {
    let mut e = el().size(16., 16.);
    if let (Some(images), Some(svg)) = (images, ICONS.get(name)) {
        let img = images.svg(svg, 16., 2.);
        e = e.pixels_fit(img.pixels(), rune::SurfaceFit::Fit);
    }
    e
}
pub fn scope(s: &State, key: &str) -> El {
    if key.is_empty() {
        return icon(s, "Layers");
    }
    if let Some((_, name)) = key.split_once('/') {
        return icon(
            s,
            match name {
                "Likes" => "Heart",
                "Liked videos" | "Upvoted" => "ThumbsUp",
                "Reposts" => "Repeat2",
                "Downloaded" => "Download",
                "Watch later" => "Clock",
                "Bookmarks" => "Bookmark",
                _ => "List",
            },
        );
    }
    let mut frame = el().size(16., 16.).radius(4.).center();
    let plugin = s
        .plugins
        .as_array()
        .into_iter()
        .flatten()
        .find(|p| field(p, "id") == key);
    let url = plugin
        .and_then(|p| p["loginUrl"].as_str().or(p["site"].as_str()))
        .and_then(|raw| Url::parse(raw).ok())
        .map(|u| {
            u.query_pairs()
                .find_map(|(_, value)| {
                    Url::parse(&value)
                        .ok()
                        .filter(|v| matches!(v.scheme(), "http" | "https"))
                })
                .unwrap_or(u)
        })
        .and_then(|u| u.join("/favicon.ico").ok());
    if let Some(img) = url.and_then(|u| s.images.as_ref()?.get("", u.as_str(), 16., 2.)) {
        frame = frame.pixels_fit(img.pixels(), rune::SurfaceFit::Fit);
    } else {
        frame = frame.child(icon(s, "Globe"));
    }
    frame
}
