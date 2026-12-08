use super::*;
use rune_kit::headless::Dialog;

pub fn show(
    key: &str,
    title: &str,
    trigger: &str,
    placement: El,
    panel: El,
    locked: bool,
    close: impl Fn(&mut State) + 'static,
) -> El {
    let mut layer = Vec::new();
    Dialog::new(key)
        .open(true)
        .label(title)
        .focus_return(trigger)
        .close_disabled(locked)
        .on_close(close)
        .scrim(
            el().fill(rune::color::hex("#000000").unwrap().alpha(0.32))
                .backdrop_blur(4.),
        )
        .layer_box(placement)
        .content(
            panel
                .radius(16.)
                .clip_rounded(16.)
                .border(1., rune::color::hex("#383838").unwrap())
                .fill(rune::color::hex("#202020").unwrap()),
        )
        .build(&mut layer);
    el().pin(Some(0.), Some(0.), Some(0.), Some(0.))
        .children(layer)
}
