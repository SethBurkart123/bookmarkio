import CoreSpotlight
import SwiftUI

/// The one place links come in. They wait in `Launch` for the screen that opens them; a connect link asks first when signed in.
struct OpensLinks: ViewModifier {
    @Environment(AppModel.self) private var model
    private let launch = Launch.shared

    func body(content: Content) -> some View {
        content
            .onOpenURL(perform: open)
            .onContinueUserActivity(CSSearchableItemActionType) { found in
                launch.link = (found.userInfo?[CSSearchableItemActivityIdentifier] as? String).map(AppLink.bookmark)
            }
            .alert("Connect to Another Server?", isPresented: Binding(get: { switching != nil }, set: { _ in }), presenting: switching) { server in
                Button("Sign Out and Connect", role: .destructive) { model.signOut() }
                Button("Cancel", role: .cancel) { launch.link = nil }
            } message: { server in
                let unsent = model.account?.library.unsent.isEmpty == false ? " Changes that haven't reached it yet are lost." : ""
                Text("This signs you out of \(model.account.map { ServerAddress.display($0.client.server) } ?? "this server") to connect to \(ServerAddress.candidates(for: server).first.map(ServerAddress.display) ?? server). Your library stays on the server.\(unsent)")
            }
            .sheet(isPresented: Binding(get: { if case .reset = launch.link { true } else { false } }, set: { if !$0 { launch.link = nil } })) {
                if case let .reset(server, token) = launch.link { ResetPasswordView(server: server, token: token) }
            }
    }

    /// The server a connect link asks to leave this one for.
    private var switching: String? {
        if model.account != nil, case let .connect(server, _) = launch.link { server } else { nil }
    }

    private func open(_ url: URL) {
        guard let link = AppLink(url) else { return }
        if case let .connect(server, _) = link, let current = model.account?.client.server, ServerAddress.candidates(for: server).contains(current) {
            model.alert = ("Already connected", "You're signed in to \(ServerAddress.display(current)).")
        } else {
            launch.link = link
        }
    }
}
