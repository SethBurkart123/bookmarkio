import SwiftUI

/// The changes a post's row, menu or screen can make, each one sent to the server as the desktop sends it.
@MainActor
enum BookmarkActions {
    static func setArchived(_ archived: Bool, _ bookmark: Bookmark, client: BookmarkioClient) async throws {
        try await client.perform("POST", "/api/bookmarks/bulk", json: ["ids": [bookmark.id], "archived": archived])
    }

    static func delete(_ bookmark: Bookmark, client: BookmarkioClient) async throws {
        try await client.perform("DELETE", "/api/bookmarks/" + escape(bookmark.id))
    }

    /// Sent as a change, so a tag another device added meanwhile stays.
    static func retag(_ bookmark: Bookmark, from old: [String], to new: [String], client: BookmarkioClient) async throws -> Bookmark {
        let add = new.filter { !old.contains($0) }, remove = old.filter { !new.contains($0) }
        return try await client.send("PATCH", "/api/bookmarks/" + escape(bookmark.id), json: ["addTags": add, "removeTags": remove])
    }

    static func escape(_ id: String) -> String {
        id.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(.init(charactersIn: "-._~"))) ?? id
    }
}

/// The long-press menu every list of posts shares.
struct BookmarkMenu: View {
    let bookmark: Bookmark
    let onArchive: () -> Void
    let onTags: () -> Void
    let onDelete: () -> Void

    var body: some View {
        if let url = URL(string: bookmark.url) {
            Button("Open Original", systemImage: "safari") { UIApplication.shared.open(url) }
            ShareLink(item: url) { Label("Share", systemImage: "square.and.arrow.up") }
            Button("Copy Link", systemImage: "link") { UIPasteboard.general.url = url }
        }
        Divider()
        Button(bookmark.archived == true ? "Move to Inbox" : "Archive", systemImage: bookmark.archived == true ? "tray.and.arrow.up" : "archivebox", action: onArchive)
        Button("Tags", systemImage: "tag", action: onTags)
        Divider()
        Button("Delete", systemImage: "trash", role: .destructive, action: onDelete)
    }
}
