import CryptoKit
import SafariServices
import SwiftUI
import WebKit

/// What a web view tells the app (ios/web/bridge.ts has the other side).
enum WebMessage {
    case ready
    case openPage(String?)
    /// A post to open, with the moment a timestamp citation points to in its video.
    case openPost(String, seconds: Int?)
    case openURL(URL)
    case title(String, icon: String?)
    case error(String, unreachable: Bool)

    init?(_ body: Any) {
        guard let dict = body as? [String: Any], let type = dict["type"] as? String else { return nil }
        switch type {
        case "ready": self = .ready
        case "open-page": self = .openPage(dict["id"] as? String)
        case "open-post":
            guard let id = dict["id"] as? String else { return nil }
            self = .openPost(id, seconds: (dict["seconds"] as? NSNumber)?.intValue)
        case "open-url":
            // Safari's sheet takes only web addresses; anything else would raise.
            guard let url = (dict["url"] as? String).flatMap(URL.init(string:)), ["http", "https"].contains(url.scheme?.lowercased()), url.host() != nil else { return nil }
            self = .openURL(url)
        case "title": self = .title(dict["title"] as? String ?? "", icon: dict["icon"] as? String)
        case "error": self = .error(dict["message"] as? String ?? "", unreachable: dict["unreachable"] as? Bool ?? false)
        default: return nil
        }
    }
}

/// One of the desktop's own views (a page in its editor, an opened post), shown inside a native screen.
struct WebSurface: UIViewRepresentable {
    /// "page/<id>" or "post/<id>": the hash the web side reads.
    let route: String
    var onMessage: (WebMessage) -> Void = { _ in }
    /// Runs once the page has saved its last edit after the screen closed, for lists that show what it changed.
    var onClosed: () -> Void = {}
    /// Set by the surface so the screen can call into the page (formatting, reloading after a native edit).
    var controller: WebSurfaceController?
    @Environment(\.client) private var client
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    func makeCoordinator() -> Coordinator { Coordinator() }

    /// How much larger than the default the reader's text size is, for the page's --ios-text-scale.
    static func textScale(_ size: DynamicTypeSize) -> Double {
        let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(size))
        return UIFontMetrics(forTextStyle: .body).scaledValue(for: 17, compatibleWith: traits) / 17
    }

    private static func textScaleScript(_ scale: Double) -> String {
        "document.documentElement.style.setProperty('--ios-text-scale', '\(scale)')"
    }

    func makeUIView(context: Context) -> WKWebView {
        let spare = Self.takeSpare(client)
        let (web, handler, messages) = spare ?? Self.newWebView(client)
        if let client {
            context.coordinator.relay = WebSocketRelay(client: client)
            DispatchQueue.main.async { Self.prepare(client) } // the next post or page's, once this one has started
        }
        context.coordinator.handler = handler
        messages.target = context.coordinator
        // Posts and pages follow the reader's text size, as the native lists do.
        let scale = Self.textScale(dynamicTypeSize)
        context.coordinator.textScale = scale
        web.configuration.userContentController.addUserScript(WKUserScript(source: Self.textScaleScript(scale), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        context.coordinator.onMessage = onMessage
        context.coordinator.onClosed = onClosed
        context.coordinator.relay?.web = web
        controller?.web = web
        let encoded = route.addingPercentEncoding(withAllowedCharacters: .urlFragmentAllowed) ?? route
        let address = URL(string: "\(AppSchemeHandler.scheme)://app/index.html#/\(encoded)")!
        context.coordinator.address = address
        guard spare != nil else {
            web.load(URLRequest(url: address))
            return web
        }
        // The spare's code is already loaded and waiting for a route; one still loading starts over with this one.
        let show = Self.textScaleScript(scale) + "; if (!window.bookmarkio?.show) return false; window.bookmarkio.show(route); return true"
        web.callAsyncJavaScript(show, arguments: ["route": route], in: nil, in: .page) { result in
            if case .success(let shown as Bool) = result, shown { return }
            web.load(URLRequest(url: address))
        }
        return web
    }

    /// A web view with the account's storage, the app's scheme and the page's message channel, not yet showing anything.
    private static func newWebView(_ client: BookmarkioClient?) -> (WKWebView, AppSchemeHandler?, WeakMessageHandler) {
        let config = WKWebViewConfiguration()
        var handler: AppSchemeHandler?
        if let client {
            // Each server and account keeps its own storage: the editor keeps unsaved drafts in localStorage under the
            // email alone, and every web view has the same bookmarkio://app origin.
            config.websiteDataStore = WKWebsiteDataStore(forIdentifier: storeID(client))
            handler = AppSchemeHandler(client: client)
            config.setURLSchemeHandler(handler, forURLScheme: AppSchemeHandler.scheme)
        }
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = .all
        config.dataDetectorTypes = []
        // Added before any load: the page looks for it once, as it starts.
        let messages = WeakMessageHandler()
        config.userContentController.add(messages, name: "bookmarkio")
        let web = WKWebView(frame: .zero, configuration: config)
        web.isOpaque = false
        web.backgroundColor = .systemBackground
        web.scrollView.backgroundColor = .systemBackground
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.keyboardDismissMode = .interactive
        web.allowsLinkPreview = false
        #if DEBUG
        // Safari's Web Inspector reaches the page in development builds only.
        web.isInspectable = true
        #endif
        return (web, handler, messages)
    }

    /// WebKit takes seconds to start a web process and parse the app's code. One web view is started ahead of time for
    /// the signed-in account, its code loaded and waiting; each post or page takes it and leaves the next one starting.
    private static var spare: (web: WKWebView, handler: AppSchemeHandler?, messages: WeakMessageHandler, client: BookmarkioClient)?

    static func prepare(_ client: BookmarkioClient) {
        guard spare?.client !== client else { return }
        spare?.handler?.close()
        let (web, handler, messages) = newWebView(client)
        web.load(URLRequest(url: URL(string: "\(AppSchemeHandler.scheme)://app/index.html")!))
        spare = (web, handler, messages, client)
    }

    private static func takeSpare(_ client: BookmarkioClient?) -> (WKWebView, AppSchemeHandler?, WeakMessageHandler)? {
        guard let spare, spare.client === client else { return nil }
        self.spare = nil
        return (spare.web, spare.handler, spare.messages)
    }

    /// The same UUID every launch for one server and account.
    static func storeID(_ client: BookmarkioClient) -> UUID {
        let digest = Array(SHA256.hash(data: Data("\(client.server.absoluteString)|\(client.email.lowercased())".utf8)))
        return UUID(uuid: (digest[0], digest[1], digest[2], digest[3], digest[4], digest[5], digest[6], digest[7],
                           digest[8], digest[9], digest[10], digest[11], digest[12], digest[13], digest[14], digest[15]))
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        context.coordinator.onMessage = onMessage
        context.coordinator.onClosed = onClosed
        controller?.web = web
        let scale = Self.textScale(dynamicTypeSize)
        if scale != context.coordinator.textScale {
            context.coordinator.textScale = scale
            web.configuration.userContentController.removeAllUserScripts()
            web.configuration.userContentController.addUserScript(WKUserScript(source: Self.textScaleScript(scale), injectionTime: .atDocumentStart, forMainFrameOnly: true))
            web.evaluateJavaScript(Self.textScaleScript(scale))
        }
    }

    /// Unsaved typing is sent before the view goes: the web view is kept alive until its save answers.
    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        web.configuration.userContentController.removeScriptMessageHandler(forName: "bookmarkio")
        let relay = coordinator.relay, handler = coordinator.handler, closed = coordinator.onClosed
        web.callAsyncJavaScript("await window.bookmarkio?.flush?.()", arguments: [:], in: nil, in: .page) { _ in
            relay?.closeAll()
            handler?.close()
            closed()
            _ = web
        }
    }

    @MainActor final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
        var onMessage: (WebMessage) -> Void = { _ in }
        var onClosed: () -> Void = {}
        var textScale: Double = 1
        var relay: WebSocketRelay?
        var handler: AppSchemeHandler?
        /// The view's own address: the desktop's address handling drops the #route once loaded, so a reload uses this.
        var address: URL?

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            if let body = message.body as? [String: Any], (body["type"] as? String)?.hasPrefix("ws-") == true {
                relay?.handle(body)
            } else if let parsed = WebMessage(message.body) {
                onMessage(parsed)
            }
        }

        /// The page itself never navigates away; any link it follows opens outside it.
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let url = action.request.url else { return .cancel }
            if url.scheme == AppSchemeHandler.scheme { return .allow }
            if action.navigationType == .linkActivated, ["http", "https"].contains(url.scheme) { onMessage(.openURL(url)) }
            return .cancel
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let url = action.request.url, ["http", "https"].contains(url.scheme) { onMessage(.openURL(url)) }
            return nil
        }

        /// A web view whose content process died comes back rather than staying blank.
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            if let address { webView.load(URLRequest(url: address)) } else { webView.reload() }
        }
    }
}

/// Calls into a surface's page from native controls.
@MainActor
final class WebSurfaceController {
    weak var web: WKWebView?

    func run(_ command: String) {
        web?.callAsyncJavaScript("return window.bookmarkio?.command?.(name) ?? false", arguments: ["name": command], in: nil, in: .page, completionHandler: nil)
    }

    /// Asks the page to load its post again, after the app changed it (tags, archive).
    func reload() {
        web?.evaluateJavaScript("dispatchEvent(new Event('bookmarkio:reload'))")
    }
}

/// WKUserContentController holds its handlers strongly; this breaks the cycle through the coordinator.
private final class WeakMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(controller, didReceive: message)
    }
}

/// A link from a post or page, in Safari's own sheet with Reader and the share button.
struct SafariView: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> SFSafariViewController {
        let config = SFSafariViewController.Configuration()
        config.entersReaderIfAvailable = false
        return SFSafariViewController(url: url, configuration: config)
    }
    func updateUIViewController(_ controller: SFSafariViewController, context: Context) {}
}

extension URL: @retroactive Identifiable {
    public var id: String { absoluteString }
}

/// Pushes a route onto the navigation stack the current screen is in.
struct OpenRouteAction {
    let push: (Route) -> Void
    func callAsFunction(_ route: Route) { push(route) }
}

private struct OpenRouteKey: EnvironmentKey {
    static var defaultValue: OpenRouteAction { OpenRouteAction { _ in } }
}

extension EnvironmentValues {
    var openRoute: OpenRouteAction {
        get { self[OpenRouteKey.self] }
        set { self[OpenRouteKey.self] = newValue }
    }
}
