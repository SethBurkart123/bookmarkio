import SwiftUI

/// The changes a post's row, menu or screen can make, each one sent to the server as the desktop sends it.
@MainActor
enum BookmarkActions {
    static func setArchived(_ archived: Bool, _ bookmark: Bookmark, client: BookmarkioClient) async throws {
        try await client.setArchived(archived, ids: [bookmark.id])
    }

    static func delete(_ bookmark: Bookmark, client: BookmarkioClient) async throws {
        try await client.deleteBookmark(id: bookmark.id)
    }

    /// Sent as a change, so a tag another device added meanwhile stays.
    static func retag(_ bookmark: Bookmark, from old: [String], to new: [String], client: BookmarkioClient) async throws -> Bookmark {
        let add = new.filter { !old.contains($0) }, remove = old.filter { !new.contains($0) }
        return try await client.retagBookmark(id: bookmark.id, add: add, remove: remove)
    }
}

/// The long-press menu every list of posts shares.
struct BookmarkMenu: View {
    let bookmark: Bookmark
    let onArchive: () -> Void
    let onTags: () -> Void
    let onDelete: () -> Void

    var body: some View {
        if let url = bookmark.webURL {
            Button("Open Original", systemImage: "safari") { UIApplication.shared.open(url) }
            ShareLink(item: url) { Label("Share", systemImage: "square.and.arrow.up") }
            Button("Copy Link", systemImage: "link") { UIPasteboard.general.url = url }
        }
        NewWindowButton(route: "post/\(bookmark.id)")
        Divider()
        Button(bookmark.archived == true ? "Move to Inbox" : "Archive", systemImage: bookmark.archived == true ? "tray.and.arrow.up" : "archivebox", action: onArchive)
        Button("Tags", systemImage: "tag", action: onTags)
        Divider()
        Button("Delete", systemImage: "trash", role: .destructive, action: onDelete)
    }
}

/// Opens a post or page ("post/<id>", "page/<id>") in a window of its own, where the device has windows.
struct NewWindowButton: View {
    let route: String
    @Environment(\.openWindow) private var openWindow
    @Environment(\.supportsMultipleWindows) private var supportsMultipleWindows

    var body: some View {
        if supportsMultipleWindows {
            Button("Open in New Window", systemImage: "macwindow.badge.plus") { openWindow(value: route) }
        }
    }
}

/// A post picked up from a list: its link for other apps, its id for a page it is dropped on.
struct DraggedPost: Codable, Transferable {
    let id: String
    let url: String

    static var transferRepresentation: some TransferRepresentation {
        ProxyRepresentation(exporting: \.url)
        CodableRepresentation(contentType: .json)
    }
}
