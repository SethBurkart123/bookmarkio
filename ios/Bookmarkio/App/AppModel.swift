import SwiftUI
import WebKit
import WidgetKit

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

    /// The server ends every session of an account on a new password, this one too: sign in again with it.
    func changePassword(_ password: String, to newPassword: String) async throws {
        guard let old = account else { return }
        try await endingSession(of: old) { try await old.client.changePassword(password, to: newPassword) }
        do {
            let next = try await BookmarkioClient.signIn(server: old.client.server, email: old.client.email, password: newPassword, register: false, device: UIDevice.current.name)
            WebPage.discardSpare()
            try signedIn(server: old.client.server, as: next)
            alert = ("Password changed", "Your other devices were signed out.")
        } catch {
            signOut(ended: true)
            alert = ("Password changed", "Sign in with your new password.")
        }
    }

    func deleteAccount(password: String) async throws {
        guard let old = account else { return }
        try await endingSession(of: old) { try await old.client.deleteAccount(password: password) }
        signOut()
    }

    /// Makes a change that ends this session on purpose, so the refusals that follow aren't taken for being signed out.
    private func endingSession(of account: Account, by change: () async throws -> Void) async throws {
        account.stopSync()
        account.endingSession = true
        do {
            try await change()
        } catch {
            account.endingSession = false
            account.startSync()
            throw error
        }
    }

    private func use(_ session: StoredSession) {
        account = Account(client: BookmarkioClient(session), app: self)
        account?.startSync()
    }

    /// Signing out takes the account's library off this device before anyone can sign in again. When the server ended the
    /// session instead, what it never got stays for the next sign-in: writing in the web views' own storage, and the library's edits.
    func signOut(ended: Bool = false) {
        guard let old = account else { return }
        old.stopSync()
        old.store.forget(except: ended ? "edits" : nil)
        Spotlight.clear()
        SessionStore.clear()
        WidgetCenter.shared.reloadAllTimelines()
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
