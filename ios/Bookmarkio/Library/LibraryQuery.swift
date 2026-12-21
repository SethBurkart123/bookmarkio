import Foundation

/// What a list of bookmarks shows: the desktop sidebar's choices (Inbox or Archive, a platform, a tag) and its sort.
struct LibraryQuery: Hashable {
    enum Status: String, CaseIterable { case all, inbox, archive }
    enum Sort: String, CaseIterable { case saved, posted, title, author }

    var status: Status = .all
    var plugin: String?
    var tag: String?
    var text = ""
    var sort: Sort = .saved

    var items: [URLQueryItem] {
        var q: [URLQueryItem] = []
        if status != .all { q.append(.init(name: "status", value: status.rawValue)) }
        if let plugin { q.append(.init(name: "plugin", value: plugin)) }
        if let tag { q.append(.init(name: "tag", value: tag)) }
        let text = text.trimmingCharacters(in: .whitespaces)
        if !text.isEmpty { q.append(.init(name: "q", value: text)) }
        // A search ranks by relevance, as on desktop.
        if text.isEmpty {
            q.append(.init(name: "sort", value: sort.rawValue))
            q.append(.init(name: "dir", value: sort == .title || sort == .author ? "asc" : "desc"))
        }
        return q
    }

    var isFiltered: Bool { status != .all || plugin != nil || tag != nil }

    func title(platformName: (String) -> String) -> String {
        if let tag { return tag }
        if let plugin { return plugin.split(separator: "/", maxSplits: 1).dropFirst().first.map(String.init) ?? platformName(plugin) } // a collection: "<platform>/<name>"
        switch status {
        case .all: return "Library"
        case .inbox: return "Inbox"
        case .archive: return "Archive"
        }
    }
}

/// A query's posts: from the library on this device once it has a copy, else (and for search text) from the server a
/// page at a time.
@MainActor @Observable
final class BookmarkFeed {
    private(set) var items: [Bookmark] = []
    private(set) var loading = false
    private(set) var finished = false
    private(set) var loadedOnce = false
    private var generation = 0
    private static let page = 40

    func reload(_ query: LibraryQuery, client: BookmarkioClient, library: Library?) async throws {
        generation += 1
        if query.text.trimmingCharacters(in: .whitespaces).isEmpty, let library, library.ready {
            items = library.posts(matching: query)
            finished = true
            loadedOnce = true
            return
        }
        let mine = generation
        loading = true
        defer { if mine == generation { loading = false } }
        let first = try await client.bookmarks(query.items + [.init(name: "limit", value: "\(Self.page)")])
        guard mine == generation else { return }
        items = first
        finished = first.count < Self.page
        loadedOnce = true
    }

    func more(_ query: LibraryQuery, client: BookmarkioClient) async throws {
        guard !loading, !finished else { return }
        let mine = generation
        loading = true
        defer { if mine == generation { loading = false } }
        let next = try await client.bookmarks(query.items + [.init(name: "limit", value: "\(Self.page)"), .init(name: "offset", value: "\(items.count)")])
        guard mine == generation else { return }
        let known = Set(items.map(\.id))
        items += next.filter { !known.contains($0.id) }
        finished = next.count < Self.page
    }

    func update(_ id: String, _ change: (inout Bookmark) -> Void) {
        guard let i = items.firstIndex(where: { $0.id == id }) else { return }
        change(&items[i])
    }

    func remove(_ id: String) {
        items.removeAll { $0.id == id }
    }
}
