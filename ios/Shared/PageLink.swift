import SwiftUI

/// A page by its link: https://<server>/p/<token>[/<page>].
struct PageLink: Hashable, Identifiable {
    let server: URL
    let token: String
    let page: String?

    var id: Self { self }

    init?(_ url: URL) {
        guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false), let host = parts.host else { return nil }
        // Plain http only where the network is private, as when signing in.
        guard parts.scheme == "https" || (parts.scheme == "http" && ServerAddress.isLocal(host)) else { return nil }
        // A server behind a proxy may sit under a path of its own, ahead of /p/.
        let path = parts.percentEncodedPath.split(separator: "/").map(String.init)
        guard let at = path.lastIndex(of: "p"), (2...3).contains(path.count - at), path[at + 1].wholeMatch(of: /[\w-]{20,64}/) != nil else { return nil }
        parts.percentEncodedPath = path[..<at].map { "/" + $0 }.joined()
        parts.query = nil
        parts.fragment = nil
        guard let server = parts.url else { return nil }
        self.server = server
        token = path[at + 1]
        page = path.count - at == 3 ? path[at + 2].removingPercentEncoding : nil
    }

    func isOn(_ other: URL) -> Bool {
        func origin(_ url: URL) -> String {
            let port = url.port ?? (url.scheme == "https" ? 443 : 80)
            return "\(url.scheme ?? "")://\(url.host()?.lowercased() ?? ""):\(port)\(url.path().trimmingCharacters(in: ["/"]))"
        }
        return origin(server) == origin(other)
    }

    /// The page's address in the app's routes and web views: "link/<token>[/<page>]".
    var route: String { "link/" + token + (page.map { "/" + $0 } ?? "") }
}

struct OpenLinkAction {
    let run: (PageLink) -> Void
    func callAsFunction(_ link: PageLink) { run(link) }
}

extension EnvironmentValues {
    @Entry var openLink = OpenLinkAction { _ in }
}
