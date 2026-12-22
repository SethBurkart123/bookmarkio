import SwiftUI
import WebKit

/// Which account the app is signed in to, if any, and what it has to tell the reader.
@MainActor @Observable
final class AppModel {
    private(set) var account: Account?
    var alert: (title: String, message: String)?

    init() {
        if let stored = SessionStore.load() { use(stored) }
    }

    func signedIn(server: URL, as signedIn: SignedIn) throws {
        let session = StoredSession(server: server, email: signedIn.email, token: signedIn.token)
        guard SessionStore.save(session) else {
            throw ServerError(status: 0, message: "This \(UIDevice.current.model) couldn't save the sign-in to its keychain. Try again.")
        }
        use(session)
    }

    private func use(_ session: StoredSession) {
        account = Account(client: BookmarkioClient(server: session.server, email: session.email, token: session.token), app: self)
        account?.startSync()
    }

    /// Signing out takes the account's library off this device before anyone can sign in again. When the server ended the
    /// session instead, writing it never got stays in the web views' own storage for the next sign-in.
    func signOut(ended: Bool = false) {
        guard let old = account else { return }
        old.stopSync()
        old.store.forget()
        SessionStore.clear()
        WebPage.discardSpare()
        account = nil
        Task {
            await old.client.signOut()
            if !ended { try? await WKWebsiteDataStore.remove(forIdentifier: old.client.storeID) }
        }
    }

    func signedOut(_ account: Account) {
        guard account === self.account else { return }
        signOut(ended: true)
        alert = ("Signed out", "Your session on this server ended. Sign in again to keep going.")
    }
}
