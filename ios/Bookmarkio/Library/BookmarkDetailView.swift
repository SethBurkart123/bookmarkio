import SwiftUI

/// An opened post: the desktop's view of it (the post, its archived article, transcript, note and backlinks) under a
/// native bar with Share and a menu for the rest.
struct BookmarkDetailView: View {
    let id: String
    /// Where the transcript starts, when a timestamp citation opened this post.
    var seconds: Int?
    /// The server's copy, for a post this device doesn't have yet.
    @State private var fetched: Bookmark?
    @State private var tagging = false
    @State private var confirmingDelete = false
    @Environment(Account.self) private var account
    @Environment(\.dismiss) private var dismiss
    @Environment(\.closeRoot) private var closeRoot

    private var bookmark: Bookmark? { account.library.posts[id] ?? fetched.flatMap(account.library.pending) }

    var body: some View {
        WebSurface(route: .bookmark(id, seconds: seconds))
            .ignoresSafeArea(.container, edges: .bottom)
            .navigationTitle(bookmark.map { account.platformName($0.plugin) } ?? "")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if let bookmark {
                    if let url = bookmark.webURL {
                        ToolbarItem(placement: .primaryAction) { ShareLink(item: url, subject: Text(bookmark.headline)) }
                    }
                    ToolbarItem(placement: .primaryAction) {
                        Menu("More", systemImage: "ellipsis") {
                            BookmarkMenu(bookmark: bookmark, onTags: { tagging = true }, onDelete: { confirmingDelete = true })
                        }
                    }
                }
            }
            .focusedSceneValue(\.openPost, bookmark.map { post in
                PostActions(id: post.id, archived: post.archived == true, archive: { account.library.edit(BookmarkEdit(ids: [post.id], archived: post.archived != true)) },
                            tags: { tagging = true }, delete: { confirmingDelete = true })
            })
            .task {
                guard bookmark == nil else { return }
                do { fetched = try await account.client.bookmark(id: id) } catch { account.report(error, quiet: true) }
            }
            .sheet(isPresented: $tagging) { if let bookmark { TagEditor(posts: [bookmark]) } }
            .confirmationDialog("Delete this post?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) {
                    account.library.edit(BookmarkEdit(ids: [id], delete: true))
                    if let closeRoot { closeRoot() } else { dismiss() }
                }
            } message: {
                Text("Its tags and notes go with it.")
            }
    }
}
