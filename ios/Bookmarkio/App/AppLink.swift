import SwiftUI

/// A bookmarkio:// link from outside the app: the desktop's QR code, the reset mail.
enum AppLink: Equatable {
    case connect(server: String, invite: String)
    case reset(server: URL, token: String)

    init?(_ url: URL) {
        guard url.scheme?.lowercased() == "bookmarkio", let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        let value = { (name: String) in parts.queryItems?.first { $0.name == name }?.value ?? "" }
        switch parts.host {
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
}

/// The one place links come in. A connect link waits in `AppModel.link` for ConnectFlow; signed in, it asks first.
struct OpensLinks: ViewModifier {
    @Environment(AppModel.self) private var model

    func body(content: Content) -> some View {
        content
            .onOpenURL(perform: open)
            .alert("Connect to Another Server?", isPresented: Binding(get: { switching != nil }, set: { _ in }), presenting: switching) { server in
                Button("Sign Out and Connect", role: .destructive) { model.signOut() }
                Button("Cancel", role: .cancel) { model.link = nil }
            } message: { server in
                let unsent = model.account?.library.unsent.isEmpty == false ? " Changes that haven't reached it yet are lost." : ""
                Text("This signs you out of \(model.account.map { ServerAddress.display($0.client.server) } ?? "this server") to connect to \(ServerAddress.candidates(for: server).first.map(ServerAddress.display) ?? server). Your library stays on the server.\(unsent)")
            }
            .sheet(isPresented: Binding(get: { if case .reset = model.link { true } else { false } }, set: { if !$0 { model.link = nil } })) {
                if case let .reset(server, token) = model.link { ResetPasswordView(server: server, token: token) }
            }
    }

    /// The server a connect link asks to leave this one for.
    private var switching: String? {
        if model.account != nil, case let .connect(server, _) = model.link { server } else { nil }
    }

    private func open(_ url: URL) {
        guard let link = AppLink(url) else { return }
        if case let .connect(server, _) = link, let current = model.account?.client.server, ServerAddress.candidates(for: server).contains(current) {
            model.alert = ("Already connected", "You're signed in to \(ServerAddress.display(current)).")
        } else {
            model.link = link
        }
    }
}
