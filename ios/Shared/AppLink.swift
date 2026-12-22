import Foundation

/// A bookmarkio:// address that opens something in the app: from the widget, the desktop's QR code, the reset mail or a shared page in a browser.
enum AppLink: Hashable {
    case addLink
    case bookmark(String)
    case page(String)
    case link(PageLink)
    case connect(server: String, invite: String)
    case reset(server: URL, token: String)

    /// bookmarkio://add, post/<id>, page/<id>, open?url=<a page's link>, connect?server=&invite= and reset?server=&token=
    init?(_ url: URL) {
        guard url.scheme?.lowercased() == "bookmarkio", let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        let id = String(parts.path.dropFirst())
        let value = { (name: String) in parts.queryItems?.first { $0.name == name }?.value ?? "" }
        switch parts.host {
        case "add":
            self = .addLink
        case "post" where !id.isEmpty:
            self = .bookmark(id)
        case "page" where !id.isEmpty:
            self = .page(id)
        case "open":
            guard let link = URL(string: value("url")).flatMap(PageLink.init) else { return nil }
            self = .link(link)
        case "connect" where !value("server").isEmpty:
            self = .connect(server: value("server"), invite: value("invite"))
        case "reset" where !value("token").isEmpty:
            // The same rules as a typed address, so a link can't send a new password over plain HTTP to the internet.
            guard let server = ServerAddress.candidates(for: value("server")).first else { return nil }
            self = .reset(server: server, token: value("token"))
        default:
            return nil
        }
    }

    static func url(bookmark id: String) -> URL { URL(string: "bookmarkio://post/" + URLPath.segment(id))! }
}
