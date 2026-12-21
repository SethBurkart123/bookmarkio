import SwiftUI

/// The signed-in server and what every screen shares: the platforms and tags for filters and tag pickers.
@MainActor @Observable
final class AppModel {
    private(set) var client: BookmarkioClient?
    var facets: Facets?
    /// Each platform's mark by id, as desktop draws it: its logo, else its site's favicon.
    private(set) var icons: [String: UIImage] = [:]
    var alert: (title: String, message: String)?
    /// Bumped after any change to bookmarks made here, so every list showing them reloads.
    var libraryVersion = 0
    var pagesVersion = 0

    init() {
        if let stored = SessionStore.load() {
            client = BookmarkioClient(server: stored.server, email: stored.email, token: stored.token)
        }
    }

    func signedIn(server: URL, as account: SignedIn) {
        SessionStore.save(StoredSession(server: server, email: account.email, token: account.token))
        client = BookmarkioClient(server: server, email: account.email, token: account.token)
    }

    func signOut() {
        let old = client
        SessionStore.clear()
        client = nil
        facets = nil
        Task { await old?.signOut() }
    }

    func loadFacets() async {
        guard let client else { return }
        let next = try? await client.facets()
        if let next { facets = next }
        await loadIcons()
    }

    private func loadIcons() async {
        guard let client, let shown = facets?.plugins, let plugins = try? await client.plugins() else { return }
        for plugin in plugins where icons[plugin.id] == nil && shown.contains(where: { $0.id == plugin.id }) {
            guard let page = plugin.iconPage, let host = page.host() else { continue }
            var image = UIImage.logo(host: host)
            if image == nil, let favicon = URL(string: "/favicon.ico", relativeTo: page), let (data, _) = try? await URLSession.shared.data(from: favicon) {
                image = UIImage(data: data)
            }
            // One size for logos and favicons alike; a favicon keeps its colours rather than taking the sidebar's tint.
            icons[plugin.id] = image.map { image in
                UIGraphicsImageRenderer(size: CGSize(width: 20, height: 20)).image { _ in image.draw(in: CGRect(x: 0, y: 0, width: 20, height: 20)) }
                    .withRenderingMode(image.renderingMode == .alwaysTemplate ? .alwaysTemplate : .alwaysOriginal)
            }
        }
    }

    func platformName(_ id: String) -> String {
        facets?.plugins.first { $0.id == id }?.name ?? id.capitalized
    }

    /// Every failure lands here, so no screen needs its own error UI. A refused session goes back to Connect.
    func report(_ error: Error) {
        if let server = error as? ServerError, server.signedOut {
            alert = ("Signed out", "Your session on this server ended. Sign in again to keep going.")
            signOut()
            return
        }
        if error is CancellationError || (error as? URLError)?.code == .cancelled { return }
        if let url = error as? URLError, [.cannotConnectToHost, .cannotFindHost, .timedOut, .notConnectedToInternet, .networkConnectionLost].contains(url.code) {
            alert = ("Can't reach your server", "Check that \(client.map { ServerAddress.display($0.server) } ?? "it") is running and that this \(UIDevice.current.model) is on the same network or tailnet.")
            return
        }
        alert = ("Something went wrong", error.localizedDescription)
    }
}

private struct ClientKey: EnvironmentKey {
    static let defaultValue: BookmarkioClient? = nil
}

extension EnvironmentValues {
    var client: BookmarkioClient? {
        get { self[ClientKey.self] }
        set { self[ClientKey.self] = newValue }
    }
}
