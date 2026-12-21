import SwiftUI

/// The signed-in server and what every screen shares: the platforms and tags for filters and tag pickers.
@MainActor @Observable
final class AppModel {
    private(set) var client: BookmarkioClient?
    var facets: Facets?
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
        let next = try? await client.get("/api/facets", as: Facets.self)
        if let next { facets = next }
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
            alert = ("Can't reach your server", "Check that \(client.map { ServerAddress.display($0.server) } ?? "it") is running and that this iPhone is on the same network or tailnet.")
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
