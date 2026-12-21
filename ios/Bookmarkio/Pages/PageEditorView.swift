import SwiftUI

/// A page in the desktop's editor: the same blocks, slash menu, tables, mentions and autosave, with a native bar.
struct PageEditorView: View {
    /// "<page id>" for your own page, "<owner id>/<page id>" for one shared with you.
    let id: String
    @State private var title: String
    @State private var icon: String?
    @State private var safari: URL?
    @State private var confirmingDelete = false
    @State private var sharing = false
    @State private var controller = WebSurfaceController()
    @Environment(AppModel.self) private var model
    @Environment(\.client) private var client
    @Environment(\.openRoute) private var openRoute
    @Environment(\.dismiss) private var dismiss
    @Environment(\.closeDetail) private var closeDetail

    init(id: String, title: String) {
        self.id = id
        _title = State(initialValue: title)
    }

    private var address: PageAddress { PageAddress(route: id) }

    var body: some View {
        WebSurface(route: "page/\(id)", onMessage: handle, onClosed: { model.pagesVersion += 1 }, controller: controller)
            .ignoresSafeArea(.container, edges: .bottom)
            .navigationTitle(title.isEmpty ? "Untitled" : title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button("Share", systemImage: "person.crop.circle.badge.plus") { sharing = true }
                }
                // Only the owner deletes a page: someone it's shared with can't.
                if address.isOwn {
                    ToolbarItem(placement: .primaryAction) {
                        Menu("More", systemImage: "ellipsis") {
                            Button("Delete Page", systemImage: "trash", role: .destructive) { confirmingDelete = true }
                        }
                    }
                }
            }
            .sheet(item: $safari) { SafariView(url: $0).ignoresSafeArea() }
            .sheet(isPresented: $sharing) { PageShareSheet(page: address, title: title) }
            .confirmationDialog("Delete this page?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive, action: delete)
            } message: {
                Text("Pages inside it go too.")
            }
    }

    private func handle(_ message: WebMessage) {
        switch message {
        case let .title(text, icon):
            title = text
            self.icon = icon
        case let .openPage(id?) where id != self.id: openRoute(.page(id: id, title: ""))
        case .openPage(nil): close() // deleted elsewhere
        case let .openPost(id, seconds): openRoute(.bookmarkID(id, seconds: seconds))
        case let .openURL(url): safari = url
        case let .error(text, unreachable): model.report(unreachable ? URLError(.cannotConnectToHost) as Error : ServerError(status: 0, message: text))
        default: break
        }
    }

    private func delete() {
        guard let client, address.isOwn else { return }
        Task {
            do {
                try await client.deletePage(id: address.id)
                model.pagesVersion += 1
                close()
            } catch { model.report(error) }
        }
    }

    /// Beside a list the screen closes there; pushed, it goes back.
    private func close() {
        if let closeDetail { closeDetail() } else { dismiss() }
    }
}
