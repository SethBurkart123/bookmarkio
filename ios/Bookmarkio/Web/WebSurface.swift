import QuickLook
import SafariServices
import SwiftUI
import WebKit

/// One of the desktop's own views (a page in its editor, an opened post), shown inside a native screen. What it links to
/// opens the iOS way: posts and pages as screens, the web in Safari's sheet, a saved file in Quick Look.
struct WebSurface: View {
    let route: Route
    /// The page's title as it is typed.
    var onTitle: (String) -> Void = { _ in }
    /// The page was deleted elsewhere.
    var onGone: () -> Void = {}
    @State private var safari: URL?
    @State private var file: URL?
    @State private var clipping: Clip?
    @State private var row: DatabaseRow?
    @Environment(Account.self) private var account
    @Environment(\.openRoute) private var openRoute
    @Environment(\.openLink) private var openLink

    var body: some View {
        WebSurfaceView(address: Self.address(of: route), account: account, onMessage: handle)
            .sheet(item: $safari) { SafariView(url: $0).ignoresSafeArea() }
            .quickLookPreview($file)
            .sheet(item: $clipping) { clip in
                if case let .bookmark(id, _) = route { ClipSheet(bookmark: id, clip: clip) { openRoute(.page($0)) } }
            }
            .sheet(item: $row) { DatabaseRowSheet(row: $0, open: openRoute.run) }
    }

    /// What the web side reads (show in ios/web/main.tsx): "page/<id>", "post/<id>?t=<seconds>" (ids percent-encoded) or "graph".
    private static func address(of route: Route) -> String {
        switch route {
        case let .bookmark(id, seconds): "post/" + URLPath.segment(id) + (seconds.map { "?t=\($0)" } ?? "")
        case let .page(id), let .folder(id): "page/" + URLPath.segment(id)
        case .graph: "graph"
        case .library, .tags, .suggestedTags: ""
        }
    }

    private func handle(_ message: WebMessage) {
        switch message {
        case let .title(text): onTitle(text)
        case let .openPage(id?): if route != .page(id) { openRoute(account.pages.page(id).map(Route.init) ?? .page(id)) }
        case .openPage(nil): onGone()
        case let .openPost(id, seconds): openRoute(.bookmark(id, seconds: seconds))
        case let .openRow(opened): row = opened
        case let .openURL(url): open(url)
        case let .clip(clip): clipping = clip
        case .selection: break // the web view keeps it, for its edit menu
        // The page keeps what it couldn't send and shows what it has, so no server is no news here either.
        case let .error(text, unreachable): account.report(unreachable ? URLError(.cannotConnectToHost) : ServerError(status: 0, message: text), quiet: true)
        }
    }

    private func open(_ url: URL) {
        // A link to a page of this server opens here rather than in Safari, unless it is the page already on screen: that
        // is a shared database or folder, sending the reader to the browser for what it holds.
        if let link = PageLink(url), link.isOn(account.client.server), route != .page(link.route) { return openLink(link) }
        switch url.scheme?.lowercased() {
        case "http", "https": if url.host() != nil { safari = url }
        case "tel", "mailto", "sms", "facetime": UIApplication.shared.open(url)
        case AppSchemeHandler.scheme:
            let name = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "name" }?.value
            Task { do { file = try await account.store.document(url.path(percentEncoded: true), name: name) } catch { account.report(error) } }
        default: break
        }
    }
}

/// What a web view tells the app (ios/web/bridge.ts has the other side).
enum WebMessage {
    case openPage(String?)
    /// A post to open, with the moment a timestamp citation points to in its video.
    case openPost(String, seconds: Int?)
    /// A database's row, to show its properties.
    case openRow(DatabaseRow)
    case openURL(URL)
    case title(String)
    /// What is selected in a transcript, or nil once nothing there is.
    case selection(Clip?)
    /// Clip to Page, chosen in the edit menu.
    case clip(Clip)
    case error(String, unreachable: Bool)

    init?(_ body: [String: Any]) {
        switch body["type"] as? String {
        case "open-page": self = .openPage(body["id"] as? String)
        case "open-post":
            guard let id = body["id"] as? String else { return nil }
            self = .openPost(id, seconds: (body["seconds"] as? NSNumber)?.intValue)
        case "open-row":
            guard let database = body["database"] as? String, let key = body["row"] as? String else { return nil }
            self = .openRow(DatabaseRow(database: database, key: key))
        case "open-url":
            guard let url = (body["url"] as? String).flatMap(URL.init(string:)) else { return nil }
            self = .openURL(url)
        case "selection":
            let text = body["text"] as? String, seconds = (body["seconds"] as? NSNumber)?.intValue
            self = .selection(text.flatMap { text in seconds.map { Clip(text: text, seconds: $0) } })
        case "title": self = .title(body["title"] as? String ?? "")
        case "error": self = .error(body["message"] as? String ?? "", unreachable: body["unreachable"] as? Bool ?? false)
        default: return nil
        }
    }
}

private struct WebSurfaceView: UIViewRepresentable {
    let address: String
    let account: Account
    let onMessage: (WebMessage) -> Void
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    func makeCoordinator() -> WebPage { WebPage.take(account) }

    func makeUIView(context: Context) -> WKWebView {
        let page = context.coordinator
        page.onMessage = onMessage
        page.setTextScale(Self.textScale(dynamicTypeSize))
        page.show(address)
        DispatchQueue.main.async { WebPage.prepare(account) } // the next post or page's, once this one has started
        return page.web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        context.coordinator.onMessage = onMessage
        context.coordinator.setTextScale(Self.textScale(dynamicTypeSize))
    }

    static func dismantleUIView(_ web: WKWebView, coordinator: WebPage) { coordinator.close() }

    /// How much larger than the default the reader's text size is.
    private static func textScale(_ size: DynamicTypeSize) -> Double {
        let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(size))
        return UIFontMetrics(forTextStyle: .body).scaledValue(for: 17, compatibleWith: traits) / 17
    }
}

/// A web view with the app's code in it, the account's storage and server, and the channel its page talks through.
@MainActor
final class WebPage: NSObject {
    let web: WKWebView
    fileprivate var onMessage: (WebMessage) -> Void = { _ in }
    private let account: Account
    private let handler: AppSchemeHandler
    private let relay: WebSocketRelay
    private var textScale: Double = 1
    /// The page's own address: the desktop's address handling drops the #route once loaded, so a reload uses this.
    private var address = URL(string: "\(AppSchemeHandler.scheme)://app/index.html")!

    private init(_ account: Account) {
        self.account = account
        handler = AppSchemeHandler(account: account)
        relay = WebSocketRelay(account: account)
        let config = WKWebViewConfiguration()
        // Each server and account keeps its own storage: the editor keeps unsaved drafts in localStorage under the
        // email alone, and every web view has the same bookmarkio://app origin.
        config.websiteDataStore = account.client.isGuest ? .nonPersistent() : WKWebsiteDataStore(forIdentifier: account.client.storeID)
        config.setURLSchemeHandler(handler, forURLScheme: AppSchemeHandler.scheme)
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = .all
        config.dataDetectorTypes = []
        web = EditorWebView(frame: .zero, configuration: config)
        super.init()
        // Added before any load: the page looks for it once, as it starts.
        config.userContentController.add(WeakMessageHandler(self), name: "bookmarkio")
        web.navigationDelegate = self
        web.uiDelegate = self
        web.isOpaque = false
        web.backgroundColor = .systemBackground
        web.scrollView.backgroundColor = .systemBackground
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.keyboardDismissMode = .interactive
        web.allowsLinkPreview = false
        #if DEBUG
        web.isInspectable = true // Safari's Web Inspector reaches the page in development builds only
        #endif
        relay.web = web
        web.load(URLRequest(url: address))
    }

    // MARK: Started ahead

    /// WebKit takes seconds to start a web process and parse the app's code. One web view is started ahead of time for
    /// the signed-in account, its code loaded and waiting; each post or page takes it and leaves the next one starting.
    private static var spare: WebPage?

    static func prepare(_ account: Account) {
        guard !account.client.isGuest, spare?.account !== account else { return }
        discardSpare()
        spare = WebPage(account)
    }

    /// The server answers again: the waiting view sends the edits that pages, since closed, couldn't.
    static func serverIsBack() { spare?.web.evaluateJavaScript("dispatchEvent(new Event('online'))") }

    static func discardSpare() {
        spare?.release()
        spare = nil
    }

    fileprivate static func take(_ account: Account) -> WebPage {
        guard let page = spare, page.account === account else { return WebPage(account) }
        spare = nil
        return page
    }

    // MARK: Showing

    fileprivate func show(_ route: String) {
        if route == "graph" { web.addGestureRecognizer(DragClaim()) }
        address = URL(string: "\(AppSchemeHandler.scheme)://app/index.html#/\(route)")!
        // A page still loading its code starts over with this route in its address.
        web.callAsyncJavaScript("if (!window.bookmarkio?.show) return false; window.bookmarkio.show(route); return true", arguments: ["route": route], in: nil, in: .page) { [self] result in
            if case .success(let shown as Bool) = result, shown { return }
            web.load(URLRequest(url: address))
        }
    }

    /// Posts and pages follow the reader's text size, as the native lists do: the whole page is laid out narrower and drawn
    /// larger, so icons and spacing keep their proportion to the words.
    fileprivate func setTextScale(_ scale: Double) {
        guard scale != textScale else { return }
        textScale = scale
        let script = "document.querySelector('meta[name=viewport]')?.setAttribute('content', 'initial-scale=\(scale), minimum-scale=\(scale), maximum-scale=\(scale), viewport-fit=cover')"
        web.configuration.userContentController.removeAllUserScripts()
        web.configuration.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        web.evaluateJavaScript(script)
    }

    /// Unsaved typing reaches the server before the view goes, or is kept in its storage: it lives on until then, also
    /// when the app leaves the screen meanwhile.
    fileprivate func close() {
        onMessage = { _ in }
        let task = UIApplication.shared.beginBackgroundTask()
        web.callAsyncJavaScript("await window.bookmarkio?.flush?.()", arguments: [:], in: nil, in: .page) { [self] _ in
            release()
            UIApplication.shared.endBackgroundTask(task)
        }
    }

    private func release() {
        web.configuration.userContentController.removeScriptMessageHandler(forName: "bookmarkio")
        relay.closeAll()
        handler.close()
    }
}

extension WebPage: WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any] else { return }
        if (body["type"] as? String)?.hasPrefix("ws-") == true { return relay.handle(body) }
        guard let parsed = WebMessage(body) else { return }
        if case let .selection(clip) = parsed { (web as? EditorWebView)?.clip = clip.map { clip in { [weak self] in self?.onMessage(.clip(clip)) } } }
        else { onMessage(parsed) }
    }

    /// The page never navigates away: what it links to opens outside it. A post's own frames (a PDF, an embed) load.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        let own = url.scheme == address.scheme && url.path() == address.path()
        guard let frame = action.targetFrame, own || (!frame.isMainFrame && action.navigationType != .linkActivated) else {
            onMessage(.openURL(url))
            return .cancel
        }
        return .allow
    }

    /// A web view whose content process died comes back rather than staying blank.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        relay.dropAll()
        webView.load(URLRequest(url: address))
    }
}

/// The page brings its own bar above the keyboard, so WebKit's row of arrows and a checkmark would only cover more of it.
private final class EditorWebView: WKWebView {
    /// Set while transcript text is selected.
    var clip: (() -> Void)?

    override var inputAccessoryView: UIView? { nil }

    override func buildMenu(with builder: any UIMenuBuilder) {
        super.buildMenu(with: builder)
        guard let clip else { return }
        let action = UIAction(title: "Clip to Page", image: UIImage(systemName: "scissors")) { _ in clip() }
        builder.insertSibling(UIMenu(options: .displayInline, children: [action]), beforeMenu: .standardEdit)
    }
}

/// Claims every drag on the graph, which pans with it: only one from the screen's edge goes back, not one from anywhere.
private final class DragClaim: UIPanGestureRecognizer, UIGestureRecognizerDelegate {
    init() {
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delegate = self
    }

    /// A drag outside the web view that would take the page's: the navigation's swipe back.
    private func outranks(_ other: UIGestureRecognizer) -> Bool {
        guard let view, let theirs = other.view else { return false }
        return other is UIPanGestureRecognizer && !theirs.isDescendant(of: view)
    }

    func gestureRecognizer(_ own: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool { touch.location(in: view).x > 24 }
    func gestureRecognizer(_ own: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { !outranks(other) }
    func gestureRecognizer(_ own: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool { outranks(other) }
}

/// WKUserContentController holds its handlers strongly; this breaks the cycle through the page.
private final class WeakMessageHandler: NSObject, WKScriptMessageHandler {
    private weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(controller, didReceive: message)
    }
}

/// A link from a post or page, in Safari's own sheet with Reader and the share button.
struct SafariView: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> SFSafariViewController { SFSafariViewController(url: url) }
    func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}

extension URL: @retroactive Identifiable {
    public var id: String { absoluteString }
}
