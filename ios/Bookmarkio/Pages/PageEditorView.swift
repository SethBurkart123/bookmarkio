import SwiftUI

/// A page in the desktop's editor: the same blocks, slash menu, tables, mentions and autosave, under a native bar.
struct PageEditorView: View {
    /// "<page id>" for your own page, "<owner id>/<page id>" for one shared with you.
    let id: String
    /// The title as it is being typed, ahead of the page tree.
    @State private var typed: String?
    @State private var confirmingDelete = false
    @State private var sharing = false
    @Environment(Account.self) private var account
    @Environment(\.dismiss) private var dismiss
    @Environment(\.closeRoot) private var closeRoot

    private var address: PageAddress { PageAddress(route: id) }
    private var title: String {
        let title = typed ?? account.pages.page(id)?.title ?? account.pages.shared.first { $0.id == id }?.page.title ?? ""
        return title.isEmpty ? "Untitled" : title
    }

    var body: some View {
        WebSurface(route: .page(id), onTitle: { typed = $0 }, onGone: gone)
            .ignoresSafeArea(.container, edges: .bottom)
            .navigationTitle(title)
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
            .sheet(isPresented: $sharing) { PageShareSheet(page: address, title: title, onLeft: close) }
            .confirmationDialog("Delete this page?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive, action: delete)
            } message: {
                Text("Pages inside it go too.")
            }
    }

    private func delete() {
        Task {
            do {
                try await account.pages.delete(address.id)
                close()
            } catch { account.report(error) }
        }
    }

    /// Deleted, or no longer shared with this person: the list of pages shared with them says so too.
    private func gone() {
        if !address.isOwn { Task { try? await account.pages.reload() } }
        close()
    }

    /// The first screen beside a list closes there; a pushed one goes back.
    private func close() {
        if let closeRoot { closeRoot() } else { dismiss() }
    }
}
