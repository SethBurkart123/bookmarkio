import SwiftUI

/// A page in the desktop's editor: the same blocks, slash menu, tables, mentions and autosave, with a native bar.
struct PageEditorView: View {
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

    init(id: String, title: String) {
        self.id = id
        _title = State(initialValue: title)
    }

    var body: some View {
        WebSurface(route: "page/\(id)", onMessage: handle, onClosed: { model.pagesVersion += 1 }, controller: controller)
            .ignoresSafeArea(.container, edges: .bottom)
            .navigationTitle(title.isEmpty ? "Untitled" : title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button("Share", systemImage: "person.crop.circle.badge.plus") { sharing = true }
                }
                ToolbarItem(placement: .primaryAction) {
                    Menu("More", systemImage: "ellipsis") {
                        Button("Delete Page", systemImage: "trash", role: .destructive) { confirmingDelete = true }
                    }
                }
            }
            .sheet(item: $safari) { SafariView(url: $0).ignoresSafeArea() }
            .sheet(isPresented: $sharing) { PageShareSheet(pageID: id, title: title) }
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
        case .openPage(nil): dismiss() // deleted elsewhere
        case let .openPost(id, seconds): openRoute(.bookmarkID(id, seconds: seconds))
        case let .openURL(url): safari = url
        case let .error(text, unreachable): model.report(unreachable ? URLError(.cannotConnectToHost) as Error : ServerError(status: 0, message: text))
        default: break
        }
    }

    private func delete() {
        guard let client else { return }
        Task {
            do {
                try await client.perform("DELETE", "/api/pages/" + BookmarkActions.escape(id))
                model.pagesVersion += 1
                dismiss()
            } catch { model.report(error) }
        }
    }
}
