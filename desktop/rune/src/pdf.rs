//! The attachment is fetched once. One worker owns its document and rasterizes the page on demand.
use crate::{button, field};
use rune::{El, Pixels, PositionedText, SurfaceFit, Waker, col, el, positioned_text, row, text, tok};
use serde_json::Value;
use std::sync::mpsc::{self, Receiver, Sender};
use url::Url;

#[derive(Clone, Copy, PartialEq)]
struct Request {
    page: usize,
    zoom: usize,
}
struct Page {
    request: Request,
    count: usize,
    pixels: Pixels,
    text: Option<PositionedText>,
}
struct Document {
    url: Url,
    title: String,
    request: Request,
    send: Sender<Request>,
    receive: Receiver<Result<Page, String>>,
    page: Option<Page>,
    error: Option<String>,
}
#[derive(Default)]
pub struct PdfViewer {
    document: Option<Document>,
    wake: Option<Waker>,
}
const ZOOM: [f32; 4] = [1., 1.25, 1.5, 2.];

impl PdfViewer {
    pub fn set_waker(&mut self, w: Waker) {
        self.wake = Some(w);
    }
    pub fn open(&mut self, base: &Url, bookmark: &Value) {
        fn find_pdf(n: &Value) -> Option<&Value> {
            if n["kind"] == "pdf" {
                return Some(n);
            }
            n["children"].as_array()?.iter().find_map(find_pdf)
        }
        let node = find_pdf(&bookmark["ui"]);
        let src = node.and_then(|n| n["src"].as_str()).map(String::from).or_else(|| {
            let a = bookmark["attachments"].get(0)?;
            let meta = &bookmark["meta"];
            let is_pdf = bookmark["plugin"] == "files"
                && (meta["type"] == "application/pdf" || field(meta, "name").to_lowercase().ends_with(".pdf"));
            if !is_pdf {
                return None;
            }
            a["path"].as_str().map(|p| format!("/media/{p}")).or_else(|| a["url"].as_str().map(String::from))
        });
        let target = src.and_then(|s| base.join(&s).ok()).filter(|u| matches!(u.scheme(), "http" | "https"));
        let Some(url) = target else {
            self.document = None;
            return;
        };
        if self.document.as_ref().is_some_and(|d| d.url == url) {
            return;
        }
        let (send, requests) = mpsc::channel();
        let (output, receive) = mpsc::channel();
        let request = Request { page: 1, zoom: 0 };
        let _ = send.send(request);
        let wake = self.wake.clone();
        let source = url.clone();
        std::thread::spawn(move || {
            let notify = |response| {
                let ok = output.send(response).is_ok();
                if let Some(w) = &wake {
                    w();
                }
                ok
            };
            if let Err(error) = render(source, requests, &notify) {
                notify(Err(error));
            }
        });
        let title = node.and_then(|n| n["alt"].as_str()).unwrap_or_else(|| field(bookmark, "title")).to_string();
        self.document = Some(Document { url, title, request, send, receive, page: None, error: None });
    }
    pub fn close(&mut self) {
        self.document = None;
    }
    pub fn poll(&mut self) -> bool {
        let Some(d) = &mut self.document else {
            return false;
        };
        let mut dirty = false;
        while let Ok(result) = d.receive.try_recv() {
            match result {
                Ok(page) if page.request == d.request => d.page = Some(page),
                Ok(_) => continue,
                Err(err) => d.error = Some(err),
            }
            dirty = true;
        }
        dirty
    }
    fn request(&mut self, delta: isize, zoom: isize) {
        let Some(d) = &mut self.document else {
            return;
        };
        let count = d.page.as_ref().map(|p| p.count).unwrap_or(1);
        d.request.page = d.request.page.saturating_add_signed(delta).clamp(1, count);
        d.request.zoom = d.request.zoom.saturating_add_signed(zoom).min(ZOOM.len() - 1);
        let _ = d.send.send(d.request);
    }
    pub fn view(&self, width: f32) -> Option<El> {
        let d = self.document.as_ref()?;
        let t = tok::theme(true);
        let mut pane = col().w(width).gap(5.);
        if let Some(e) = &d.error {
            return Some(pane.child(text(e.clone()).color(t.text_secondary)));
        }
        let Some(page) = &d.page else {
            return Some(pane.child(text("Loading PDF…").color(t.text_secondary)));
        };
        let mut tools = row().h(36.).gap(4.).items_center();
        if d.request.page > 1 {
            tools =
                tools.child(button("‹", false, |s| s.pdf.request(-1, 0)).label("Previous page").key("pdf-previous"));
        }
        tools = tools.child(text(format!("Page {} of {}", page.request.page, page.count)).color(t.text));
        if d.request.page < page.count {
            tools = tools.child(button("›", false, |s| s.pdf.request(1, 0)).label("Next page").key("pdf-next"));
        }
        tools = tools.child(el().grow(1.));
        if d.request.zoom > 0 {
            tools = tools.child(button("−", false, |s| s.pdf.request(0, -1)).label("Zoom out").key("pdf-zoom-out"));
        }
        tools = tools.child(text(format!("{}%", (ZOOM[page.request.zoom] * 100.) as u16)).color(t.text_secondary));
        if d.request.zoom + 1 < ZOOM.len() {
            tools = tools.child(button("+", false, |s| s.pdf.request(0, 1)).label("Zoom in").key("pdf-zoom-in"));
        }
        let (w, h) = page.pixels.size();
        let shown = width * ZOOM[page.request.zoom];
        let height = shown * h as f32 / w as f32;
        let mut canvas = el()
            .key(format!("pdf-page-{}", page.request.page))
            .size(shown, height)
            .label(format!("{} · page {}", d.title, page.request.page))
            .pixels_fit(&page.pixels, SurfaceFit::Fit);
        if let Some(layer) = &page.text {
            canvas = canvas.selection_group(true).child(positioned_text(layer).w_full().h_full());
        }
        pane =
            pane.child(tools).child(col().key("pdf-viewport").size(width, height.min(600.)).scroll_xy().child(canvas));
        Some(pane)
    }
}

#[cfg(target_os = "macos")]
fn render(url: Url, requests: Receiver<Request>, send: &impl Fn(Result<Page, String>) -> bool) -> Result<(), String> {
    use objc2::AnyThread;
    use objc2_core_foundation::{CGPoint, CGRect, CGSize};
    use objc2_core_graphics::{
        CGBitmapContextCreate, CGColorSpace, CGContext, CGImageAlphaInfo, CGPDFBox, CGPDFDocument, CGPDFPage,
        CGRectApplyAffineTransform,
    };
    use objc2_foundation::NSData;
    use objc2_pdf_kit::PDFDocument;
    let bytes = ureq::get(url.as_str())
        .call()
        .map_err(|e| e.to_string())?
        .body_mut()
        .with_config()
        .limit(200 * 1024 * 1024)
        .read_to_vec()
        .map_err(|e| e.to_string())?;
    let data = NSData::with_bytes(&bytes);
    drop(bytes);
    let document = unsafe { PDFDocument::initWithData(PDFDocument::alloc(), &data) }.ok_or("Invalid PDF document")?;
    let doc = unsafe { document.documentRef() }.ok_or("Missing PDF document")?;
    if !CGPDFDocument::is_unlocked(Some(&doc)) {
        return Err("This PDF requires a password. Open it to unlock it.".into());
    }
    let count = CGPDFDocument::number_of_pages(Some(&doc));
    let space = CGColorSpace::new_device_rgb().ok_or("Could not create an RGB color space")?;
    while let Ok(request) = requests.recv() {
        let request = requests.try_iter().last().unwrap_or(request);
        let page = CGPDFDocument::page(Some(&doc), request.page).ok_or("PDF page unavailable")?;
        let size = CGPDFPage::box_rect(Some(&page), CGPDFBox::CropBox).size;
        let display = if CGPDFPage::rotation_angle(Some(&page)).rem_euclid(180) == 90 {
            CGSize::new(size.height, size.width)
        } else {
            size
        };
        let ratio = display.height / display.width;
        if !ratio.is_finite() || ratio <= 0. {
            return Err("PDF has invalid page dimensions".into());
        }
        let width = ((1280. * ZOOM[request.zoom] as f64).min(4096. / ratio)).round().clamp(1., 4096.) as usize;
        let height = (width as f64 * ratio).round().clamp(1., 4096.) as usize;
        let mut rgba = vec![255u8; width * height * 4];
        let rect = CGRect::new(CGPoint::new(0., 0.), display);
        // The CGContext borrows this fixed RGBA allocation; release it before handing the allocation to Rune.
        let context = unsafe {
            CGBitmapContextCreate(
                rgba.as_mut_ptr().cast(),
                width,
                height,
                8,
                width * 4,
                Some(&space),
                CGImageAlphaInfo::PremultipliedLast.0,
            )
        }
        .ok_or("Could not render PDF page")?;
        CGContext::scale_ctm(Some(&context), width as f64 / display.width, height as f64 / display.height);
        let transform = CGPDFPage::drawing_transform(Some(&page), CGPDFBox::CropBox, rect, 0, true);
        CGContext::concat_ctm(Some(&context), transform);
        CGContext::draw_pdf_page(Some(&context), Some(&page));
        drop(context);
        let text = unsafe { document.pageAtIndex(request.page - 1) }.and_then(|p| {
            let text = unsafe { p.string() }?.to_string();
            let length = unsafe { p.numberOfCharacters() };
            if text.is_empty() || text.encode_utf16().count() > length {
                return None;
            }
            let mut offset = 0;
            let bounds = text
                .chars()
                .map(|c| {
                    let glyph = unsafe { p.characterBoundsAtIndex(offset as isize) };
                    offset += c.len_utf16();
                    let b = CGRectApplyAffineTransform(glyph, transform);
                    [
                        b.origin.x as f32,
                        (display.height - b.origin.y - b.size.height) as f32,
                        b.size.width as f32,
                        b.size.height as f32,
                    ]
                })
                .collect::<Vec<_>>();
            Some(PositionedText::new(text, bounds).view_box(display.width as f32, display.height as f32))
        });
        if !send(Ok(Page { request, count, text, pixels: Pixels::from_rgba(width as u32, height as u32, rgba) })) {
            break;
        }
    }
    Ok(())
}
#[cfg(not(target_os = "macos"))]
fn render(_: Url, _: Receiver<Request>, _: &impl Fn(Result<Page, String>) -> bool) -> Result<(), String> {
    Err("Use Open to view this PDF.".into())
}
