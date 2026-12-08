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
    let size = if matches!(
        name,
        "Play"
            | "Pause"
            | "Replay"
            | "Volume1"
            | "Volume2"
            | "VolumeX"
            | "EnterFullscreen"
            | "ExitFullscreen"
    ) {
        18.
    } else {
        16.
    };
    let mut e = el().size(size, size);
    if let (Some(images), Some(svg)) = (images, ICONS.get(name)) {
        let img = images.svg(svg, size, 2.);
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
    let Some((url, initial)) = s.platform_icons.get(key) else {
        return icon(s, "Globe");
    };
    let mut frame = el().size(16., 16.).radius(4.).center();
    if let Some(img) = s
        .images
        .as_ref()
        .and_then(|images| images.get("", url, 16., 2.))
        && img.is_ready()
        && !img.is_not_found()
    {
        frame = frame.pixels_fit(img.pixels(), rune::SurfaceFit::Fit);
    } else {
        let theme = tok::theme(true);
        frame = frame.fill(theme.card).child(
            text(initial.clone())
                .font(rune::TextStyle::new(10., 500.))
                .color(theme.text_secondary),
        );
    }
    frame
}

pub fn platform_icons(plugins: &Value) -> HashMap<String, (String, String)> {
    plugins
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| {
            let page = p["loginUrl"].as_str().or_else(|| p["site"].as_str())?;
            let url = Url::parse(page).ok()?;
            let origin = url
                .query_pairs()
                .find_map(|(_, v)| {
                    Url::parse(&v)
                        .ok()
                        .filter(|u| matches!(u.scheme(), "http" | "https"))
                })
                .unwrap_or(url);
            let favicon = origin.join("/favicon.ico").ok()?;
            Some((
                field(p, "id").into(),
                (
                    favicon.into(),
                    field(p, "name").chars().next()?.to_uppercase().to_string(),
                ),
            ))
        })
        .collect()
}
