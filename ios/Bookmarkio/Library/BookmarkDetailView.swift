import SwiftUI

/// An opened post: the desktop's view of it (the post, its archived article, transcript, note and backlinks) under a
/// native bar with Share and a menu for the rest.
struct BookmarkDetailView: View {
    private let id: String
    /// Where the transcript starts, when a timestamp citation opened this post.
    private var seconds: Int?
    @State private var bookmark: Bookmark?
    @State private var safari: URL?
    @State private var tagging = false
    @State private var confirmingDelete = false
    @State private var controller = WebSurfaceController()
    @Environment(AppModel.self) private var model
    @Environment(\.client) private var client
    @Environment(\.openRoute) private var openRoute
    @Environment(\.dismiss) private var dismiss
    @Environment(\.closeDetail) private var closeDetail

    init(bookmark: Bookmark) {
        id = bookmark.id
        _bookmark = State(initialValue: bookmark)
    }

    init(id: String, seconds: Int? = nil) {
        self.id = id
        self.seconds = seconds
    }

    var body: some View {
        WebSurface(route: "post/\(id)" + (seconds.map { "?t=\($0)" } ?? ""), onMessage: handle, controller: controller)
            .ignoresSafeArea(.container, edges: .bottom)
            .navigationTitle(bookmark.map { model.platformName($0.plugin) } ?? "")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if let bookmark, bookmark.webURL == nil {
                    // A saved file: no web address to open or share.
                    ToolbarItem(placement: .primaryAction) {
                        Menu("More", systemImage: "ellipsis") {
                            Button(bookmark.archived == true ? "Move to Inbox" : "Archive", systemImage: bookmark.archived == true ? "tray.and.arrow.up" : "archivebox", action: toggleArchive)
                            Button("Tags", systemImage: "tag") { tagging = true }
                            Divider()
                            Button("Delete", systemImage: "trash", role: .destructive) { confirmingDelete = true }
                        }
                    }
                }
                if let bookmark, let url = bookmark.webURL {
                    ToolbarItem(placement: .primaryAction) {
                        ShareLink(item: url, subject: Text(bookmark.headline))
                    }
                    ToolbarItem(placement: .primaryAction) {
                        Menu("More", systemImage: "ellipsis") {
                            Button("Open in Safari", systemImage: "safari") { safari = url }
                            Button("Copy Link", systemImage: "link") { UIPasteboard.general.url = url }
                            Divider()
                            Button(bookmark.archived == true ? "Move to Inbox" : "Archive", systemImage: bookmark.archived == true ? "tray.and.arrow.up" : "archivebox", action: toggleArchive)
                            Button("Tags", systemImage: "tag") { tagging = true }
                            Divider()
                            Button("Delete", systemImage: "trash", role: .destructive) { confirmingDelete = true }
                        }
                    }
                }
            }
            .focusedSceneValue(\.openPost, bookmark.map { PostActions(id: $0.id, archived: $0.archived == true, archive: toggleArchive, tags: { tagging = true }, delete: { confirmingDelete = true }) })
            .task { await loadIfNeeded() }
            .sheet(item: $safari) { SafariView(url: $0).ignoresSafeArea() }
            .sheet(isPresented: $tagging) {
                if let bookmark {
                    TagEditor(bookmark: bookmark) { updated in
                        self.bookmark?.tags = updated.tags
                        controller.reload()
                        model.libraryVersion += 1
                    }
                }
            }
            .confirmationDialog("Delete this post?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive, action: delete)
            } message: {
                Text("Its tags and notes go with it.")
            }
    }

    private func handle(_ message: WebMessage) {
        switch message {
        case let .openPage(id?): openRoute(.page(id: id, title: ""))
        case let .openPost(id, seconds) where id != self.id: openRoute(.bookmarkID(id, seconds: seconds))
        case let .openURL(url): safari = url
        case let .error(text, unreachable): model.report(unreachable ? URLError(.cannotConnectToHost) as Error : ServerError(status: 0, message: text))
        default: break
        }
    }

    private func loadIfNeeded() async {
        guard bookmark == nil, let client else { return }
        do { bookmark = try await client.bookmark(id: id) } catch { model.report(error) }
    }

    private func toggleArchive() {
        guard let client, let current = bookmark else { return }
        let archived = !(current.archived ?? false)
        bookmark?.archived = archived
        Task {
            do {
                try await BookmarkActions.setArchived(archived, current, client: client, library: model.library)
                model.libraryVersion += 1
            } catch {
                bookmark?.archived = current.archived // it never moved: the menu offers the same action again
                model.report(error)
            }
        }
    }

    private func delete() {
        guard let client, let current = bookmark else { return }
        Task {
            do {
                try await BookmarkActions.delete(current, client: client, library: model.library)
                model.libraryVersion += 1
                close()
            } catch { model.report(error) }
        }
    }

    /// Beside a list the screen closes there; pushed, it goes back.
    private func close() {
        if let closeDetail { closeDetail() } else { dismiss() }
    }
}
