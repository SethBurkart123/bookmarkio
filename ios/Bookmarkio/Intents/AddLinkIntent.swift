import AppIntents

/// Opens the app ready to save a link: a control for Control Center, the Lock Screen and the Action button, and a shortcut.
/// The widget builds this file too, and the system runs it in the app.
struct AddLinkIntent: AppIntent {
    static let title: LocalizedStringResource = "Add Link"
    static let description = IntentDescription("Opens Bookmarkio with the sheet for saving a link.")
    static let openAppWhenRun = true

    @MainActor func perform() async throws -> some IntentResult {
        Launch.shared.link = .addLink
        return .result()
    }
}

/// What the system asked the app to open, from outside it. MainTabs opens it and clears it, once an account is signed in.
@MainActor @Observable
final class Launch {
    static let shared = Launch()
    var link: AppLink?
}

/// An address that opens something in the app.
enum AppLink: Hashable {
    case addLink
    case bookmark(String)
    case page(String)

    /// bookmarkio://add, bookmarkio://post/<id> and bookmarkio://page/<id>, ids percent-encoded.
    init?(_ url: URL) {
        guard url.scheme == "bookmarkio" else { return nil }
        let id = String(url.path(percentEncoded: true).dropFirst()).removingPercentEncoding ?? ""
        switch url.host() {
        case "add": self = .addLink
        case "post" where !id.isEmpty: self = .bookmark(id)
        case "page" where !id.isEmpty: self = .page(id)
        default: return nil
        }
    }

    static func url(bookmark id: String) -> URL { URL(string: "bookmarkio://post/" + URLPath.segment(id))! }
}
