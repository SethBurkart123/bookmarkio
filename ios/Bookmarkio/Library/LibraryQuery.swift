import Foundation

/// What a list of bookmarks shows: the desktop sidebar's choices (Inbox or Archive, a platform and its collection, an
/// author, a tag) and its sort.
struct LibraryQuery: Hashable, Codable {
    enum Status: String, Codable { case all, inbox, archive }
    enum Sort: String, Codable, CaseIterable {
        case saved, posted, title, author

        var label: String {
            switch self {
            case .saved: "Date Saved"
            case .posted: "Date Posted"
            case .title: "Title"
            case .author: "Author"
            }
        }

        var isText: Bool { self == .title || self == .author }
    }

    var status: Status = .all
    var plugin: String?
    /// One of the platform's collections.
    var collection: String?
    var author: String?
    var tag: String?
    /// What to search for, trimmed.
    var text = ""
    var sort: Sort = .saved
    /// Newest first and A to Z to start with, as each sort is chosen.
    var ascending = false

    var items: [URLQueryItem] {
        var q: [URLQueryItem] = []
        if status != .all { q.append(.init(name: "status", value: status.rawValue)) }
        if let plugin { q.append(.init(name: "plugin", value: plugin)) }
        if let collection { q.append(.init(name: "collection", value: collection)) }
        if let author { q.append(.init(name: "author", value: author)) }
        if let tag { q.append(.init(name: "tag", value: tag)) }
        if !text.isEmpty { q.append(.init(name: "q", value: text)) }
        // A search ranks by relevance, as on desktop.
        if text.isEmpty {
            q.append(.init(name: "sort", value: sort.rawValue))
            q.append(.init(name: "dir", value: ascending ? "asc" : "desc"))
        }
        return q
    }

    var isFiltered: Bool { status != .all || plugin != nil || author != nil || tag != nil }

    /// Picking the sort in use turns it around, as in Files.
    mutating func choose(_ next: Sort) {
        ascending = next == sort ? !ascending : next.isText
        sort = next
    }

    /// The same list without its filters.
    var unfiltered: LibraryQuery { LibraryQuery(sort: sort, ascending: ascending) }

    /// A filter on a tag goes with it when it is renamed, and lifts when it is deleted.
    mutating func follow(_ change: TagChange) {
        if tag == change.from { tag = change.to }
    }

    func title(platformName: (String) -> String) -> String {
        if !text.isEmpty { return "Search" }
        if let tag { return tag }
        if let author { return author }
        if let collection { return collection }
        if let plugin { return platformName(plugin) }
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
    /// True once the list's query has been answered, if only with nothing.
    private(set) var loadedOnce = false
    /// The last try to load this query didn't work, and there is nothing to show for it.
    private(set) var failed = false
    private var shown: LibraryQuery?
    /// How far into the server's answer this got: not the number of rows, since a post can come twice or be gone since.
    private var offset = 0
    private var generation = 0
    private static let page = 40

    func reload(_ query: LibraryQuery, account: Account) async throws {
        generation += 1
        let mine = generation, library = account.library
        loading = false
        if query.text.isEmpty, library.ready { return show(library.posts(matching: query), of: query) }
        items = items.compactMap(library.pending) // a change made here shows before the server answers with it
        loading = true
        failed = false
        defer { if mine == generation { loading = false } }
        do {
            let first = try await account.client.bookmarkPage(query.items + [.init(name: "limit", value: "\(Self.page)")])
            guard mine == generation else { return }
            show(first.items.compactMap(library.pending), of: query)
            offset = first.items.count
            finished = offset >= first.total
        } catch {
            guard mine == generation, !error.isCancelled else { return }
            if error.isUnreachable, library.ready { return show(library.posts(matching: query), of: query) }
            // Rows of another query under this one's title would be wrong, and the next page would add to them.
            if query != shown { show([], of: query) }
            failed = items.isEmpty
            throw error
        }
    }

    private func show(_ posts: [Bookmark], of query: LibraryQuery) {
        items = posts
        shown = query
        finished = true
        loadedOnce = true
        failed = false
    }

    func more(_ query: LibraryQuery, account: Account) async throws {
        guard !loading, !finished, query == shown else { return }
        let mine = generation
        loading = true
        defer { if mine == generation { loading = false } }
        let next = try await account.client.bookmarkPage(query.items + [.init(name: "limit", value: "\(Self.page)"), .init(name: "offset", value: "\(offset)")])
        guard mine == generation else { return }
        let known = Set(items.map(\.id))
        items += next.items.filter { !known.contains($0.id) }.compactMap(account.library.pending)
        offset += next.items.count
        finished = next.items.isEmpty || offset >= next.total
    }
}
