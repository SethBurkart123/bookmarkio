import SwiftUI

/// An address the app opens a screen for.
enum AppLink: Hashable, Identifiable {
    /// A page by its link, https://<server>/p/<token>[/<page>], given as it is or as bookmarkio://open?url=<link>.
    case page(server: URL, token: String, page: String?)

    var id: Self { self }

    init?(_ url: URL) {
        guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        if parts.scheme == AppSchemeHandler.scheme {
            guard parts.host == "open", let inner = parts.queryItems?.first(where: { $0.name == "url" })?.value.flatMap(URL.init(string:)),
                  inner.scheme != AppSchemeHandler.scheme else { return nil }
            self.init(inner)
            return
        }
        // Plain http only where the network is private, as when signing in.
        guard let host = parts.host, parts.scheme == "https" || (parts.scheme == "http" && ServerAddress.isLocal(host)) else { return nil }
        // A server behind a proxy may sit under a path of its own, ahead of /p/.
        let path = parts.percentEncodedPath.split(separator: "/").map(String.init)
        guard let at = path.lastIndex(of: "p"), (2...3).contains(path.count - at), path[at + 1].wholeMatch(of: /[\w-]{20,64}/) != nil else { return nil }
        parts.percentEncodedPath = path[..<at].map { "/" + $0 }.joined()
        parts.query = nil
        parts.fragment = nil
        guard let server = parts.url else { return nil }
        self = .page(server: server, token: path[at + 1], page: path.count - at == 3 ? path[at + 2].removingPercentEncoding : nil)
    }

    var server: URL {
        switch self { case let .page(server, _, _): server }
    }

    func isOn(_ other: URL) -> Bool {
        func origin(_ url: URL) -> String {
            let port = url.port ?? (url.scheme == "https" ? 443 : 80)
            return "\(url.scheme ?? "")://\(url.host()?.lowercased() ?? ""):\(port)\(url.path().trimmingCharacters(in: ["/"]))"
        }
        return origin(server) == origin(other)
    }

    /// The page's address in the app's routes and web views: "link/<token>[/<page>]".
    var route: String {
        switch self { case let .page(_, token, page): "link/" + token + (page.map { "/" + $0 } ?? "") }
    }
}

struct OpenLinkAction {
    let run: (AppLink) -> Void
    func callAsFunction(_ link: AppLink) { run(link) }
}

extension EnvironmentValues {
    @Entry var openLink = OpenLinkAction { _ in }
}
