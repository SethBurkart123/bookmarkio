import SwiftUI

/// A page opened by its link, over whatever the app shows. With an account on the link's server it opens as that
/// account; otherwise as a guest, whose session keeps nothing once this closes.
struct LinkedPageCover: View {
    let link: PageLink
    @State private var account: Account?
    /// Pages inside it, opened from there.
    @State private var path: [String] = []
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Group {
            if let account {
                NavigationStack(path: $path) {
                    LinkedPageView(link: link, route: link.route, path: $path)
                        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() }.keyboardShortcut(.cancelAction) } }
                        .navigationDestination(for: String.self) { LinkedPageView(link: link, route: $0, path: $path) }
                }
                .environment(account) // on the stack, so the pages pushed on it have it too
            } else {
                ProgressView() // an empty Group would never appear, and the account is made on appearing
            }
        }
        .onAppear {
            guard account == nil else { return }
            account = model.account.flatMap { link.isOn($0.client.server) ? $0 : nil }
                ?? Account(client: BookmarkioClient(server: link.server, email: "", token: ""), app: model)
        }
        .onDisappear {
            if account?.client.isGuest == true { account?.store.forget() }
        }
    }
}

private struct LinkedPageView: View {
    let link: PageLink
    /// "link/<token>[/<page>]"
    let route: String
    @Binding var path: [String]
    @State private var title: String?
    @State private var failure: String?
    @Environment(Account.self) private var account
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Group {
            if let failure {
                ContentUnavailableView("Can't Open This Page", systemImage: "link", description: Text(failure))
            } else if title != nil {
                WebSurface(route: .page(route), onGone: { dismiss() })
                    .ignoresSafeArea(.container, edges: .bottom)
            } else {
                ProgressView()
            }
        }
        .navigationTitle(title ?? "")
        .navigationBarTitleDisplayMode(.inline)
        // A link to another page of this server, or a page inside this one, goes on the same stack.
        .environment(\.openRoute, RouteAction { if case let .page(next) = $0, next.hasPrefix("link/") { path.append(next) } })
        .environment(\.openLink, OpenLinkAction { path.append($0.route) })
        .task { await load() }
    }

    private func load() async {
        guard title == nil else { return }
        let parts = route.split(separator: "/", maxSplits: 2).map(String.init)
        do {
            title = try await account.client.linkedPage(token: parts[1], page: parts.count > 2 ? parts[2] : nil).page.displayTitle
        } catch {
            if !error.isCancelled { failure = error.localizedDescription }
        }
    }
}
