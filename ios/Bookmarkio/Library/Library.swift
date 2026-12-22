import Foundation
import Observation

/// A change made here to some posts (archive, tags, delete), kept until the server has it.
struct BookmarkEdit: Codable {
    var ids: Set<String>
    var archived: Bool?
    var addTags: [String] = []
    var removeTags: [String] = []
    var delete = false

    /// The post as this change leaves it; nil once deleted.
    func applied(to post: Bookmark) -> Bookmark? {
        guard ids.contains(post.id) else { return post }
        if delete { return nil }
        var post = post
        if let archived { post.archived = archived }
        post.tags = post.tags.filter { !removeTags.contains($0) } + addTags.filter { !post.tags.contains($0) }
        return post
    }
}

/// A tag renamed here, or deleted (`to` nil).
struct TagChange: Equatable {
    let from: String
    let to: String?
}

/// Every post this account saved, kept on this device: library lists filter and sort it here, so they show at once and
/// without a connection. After the first download, the server's event stream says which posts changed, from where the
/// last run left off. A change made here shows at once and goes to the server in turn, as soon as it can be reached.
@MainActor @Observable
final class Library {
    private(set) var posts: [String: Bookmark] = [:]
    /// Bumped on every change, so the lists showing it work theirs out again.
    private(set) var revision = 0
    /// True once a whole copy is here; until then lists ask the server.
    private(set) var ready = false
    /// Changes the server doesn't have yet, oldest first.
    private(set) var unsent: [BookmarkEdit] = []
    /// Told when the server turns a change down; the posts have gone back to how it has them.
    @ObservationIgnored var refused: (Error) -> Void = { _ in }
    @ObservationIgnored private var lastEvent: Int?
    /// Each post whose screen and files are on this device, by the revision they were downloaded at.
    @ObservationIgnored private var downloaded: [String: Int] = [:]
    @ObservationIgnored private var sending: Task<Void, Never>?
    @ObservationIgnored private var saving: Task<Void, Never>?
    @ObservationIgnored private var dirty = false
    @ObservationIgnored private let client: BookmarkioClient
    @ObservationIgnored private let store: DeviceStore

    private struct Saved: Codable {
        var lastEvent: Int?
        var posts: [Bookmark]
        var downloaded: [String: Int]
    }

    init(client: BookmarkioClient, store: DeviceStore) {
        self.client = client
        self.store = store
        unsent = store.value("edits") ?? []
        // shortcut: the whole library is one JSON file read at launch; move to SQLite once libraries reach tens of thousands.
        if let saved: Saved = store.value("library") {
            // A change waiting to be sent may be newer than this copy, which is written after it.
            posts = Dictionary(saved.posts.compactMap(pending).map { ($0.id, $0) }, uniquingKeysWith: { $1 })
            lastEvent = saved.lastEvent
            downloaded = saved.downloaded
            ready = true
        }
    }

    /// What the server's list would answer for this query: the same filters and sorts. Search text matches by its words
    /// alone; ranking by meaning is the server's.
    func posts(matching query: LibraryQuery) -> [Bookmark] {
        let words = query.text.split(whereSeparator: \.isWhitespace)
        let scope = query.plugin.map { plugin in query.collection.map { "\(plugin)/\($0)" } ?? plugin }
        let found = posts.values.filter { post in
            (query.status == .all || (post.archived == true) == (query.status == .archive))
                && (scope.map { post.scopes?.contains($0) ?? (post.plugin == $0) } ?? true)
                && (query.author.map { post.author == $0 } ?? true)
                && (query.tag.map { post.tags.contains($0) } ?? true)
                && words.allSatisfy { word in
                    ([post.title, post.text, post.author, post.note, post.url].compactMap { $0 } + post.tags).contains { $0.localizedStandardContains(word) }
                }
        }
        let keyed = found.map { post -> (String, Bookmark) in
            switch query.sort {
            case .saved: (post.savedAt ?? "", post)
            case .posted: (post.createdAt ?? "", post)
            case .title: (((post.title?.isEmpty == false ? post.title : post.text) ?? "").lowercased(), post)
            case .author: ((post.author ?? "").lowercased(), post)
            }
        }
        return keyed.sorted { a, b in a.0 == b.0 ? (a.1.id < b.1.id) == query.ascending : (a.0 < b.0) == query.ascending }.map(\.1)
    }

    /// Who saved posts are by, most saved first, as the server lists them (without faces): for when it can't be reached.
    func creators(matching text: String) -> [Creator] {
        let authored = posts.values.filter { post in post.byline.map { text.isEmpty || $0.localizedStandardContains(text) } == true }
        let by = Dictionary(grouping: authored) { [$0.plugin, $0.byline!] }
        return by.map { Creator(plugin: $0[0], author: $0[1], count: $1.count, avatar: nil) }.sorted { ($1.count, $0.author) < ($0.count, $1.author) }
    }

    // MARK: Changes made here

    func edit(_ edit: BookmarkEdit) {
        // The server takes this many posts in one request.
        let ids = Array(edit.ids)
        for start in stride(from: 0, to: ids.count, by: 10_000) {
            var part = edit
            part.ids = Set(ids[start...].prefix(10_000))
            unsent.append(part)
        }
        for id in ids { posts[id] = posts[id].flatMap(edit.applied) }
        store.keep(unsent, as: "edits")
        changed(ids)
        send()
    }

    /// The server's copy of a post with the changes it doesn't have yet; nil for one deleted here.
    func pending(_ post: Bookmark) -> Bookmark? {
        unsent.reduce(post) { post, edit in post.flatMap(edit.applied) }
    }

    /// Sends each waiting change in the order it was made. An unreachable server leaves them for the next connection.
    func send() {
        guard sending == nil, !unsent.isEmpty else { return }
        sending = Task {
            defer { sending = nil }
            while let next = unsent.first {
                var refusal: Error?
                do { try await client.editBookmarks(ids: Array(next.ids), archived: next.archived, addTags: next.addTags, removeTags: next.removeTags, delete: next.delete) } catch {
                    if error.isUnreachable || error.isCancelled { return }
                    refused(error)
                    if (error as? ServerError)?.signedOut == true { return }
                    refusal = error
                }
                unsent.removeFirst()
                store.keep(unsent, as: "edits")
                if refusal != nil { try? await fetch(next.ids) }
                changed() // a list the server answers for asks again, now that it has the change
            }
        }
    }

    // MARK: Changes on the server

    /// Shows a tag change the server has just made, ahead of its events.
    func retag(_ change: (inout Bookmark) -> Void) {
        for id in posts.keys { change(&posts[id]!) }
        changed()
    }

    /// A post the server just answered with, such as a link saved here.
    func put(_ post: Bookmark) {
        posts[post.id] = pending(post)
        changed([post.id])
    }

    /// Takes these posts again from the server; one it no longer has leaves.
    private func fetch(_ ids: some Collection<String>) async throws {
        // shortcut: one request per post; a long time offline with thousands of changes downloads everything instead.
        if ids.count > 200 { try await download(); return }
        for id in ids {
            do { posts[id] = try await pending(client.bookmark(id: id)) } catch let error as ServerError where error.status == 404 {
                posts[id] = nil
            }
        }
        if !ids.isEmpty { changed(ids) }
    }

    /// Keeps this copy in step with the server until cancelled or cut off: downloads it the first time, then applies
    /// what the event stream says changed. The kinds of change in each batch ("bookmark", "tags", "page") go to `changed`.
    func follow(connected: () -> Void, changed: (Set<String>) -> Void) async throws {
        var request = client.request("GET", "/api/events")
        request.timeoutInterval = .infinity
        if let lastEvent { request.setValue(String(lastEvent), forHTTPHeaderField: "Last-Event-ID") }
        let (lines, response) = try await client.session.bytes(for: request)
        try BookmarkioClient.check(Data(), response)
        var first = true
        var changedPosts = Set<String>(), kinds = Set<String>()
        for try await line in lines.lines {
            if line.hasPrefix("data: "), let event = try? JSONDecoder().decode(Event.self, from: Data(line.dropFirst(6).utf8)) {
                kinds.insert(event.type)
                if event.type == "bookmark", let id = event.id { changedPosts.insert(id) }
            } else if line.hasPrefix("id: "), let id = Int(line.dropFirst(4)) {
                if first {
                    connected()
                    // The first id is where the stream starts. Below where this copy got to, the server started over (a new
                    // database, a restored backup) and can't say what changed: everything comes down again.
                    if !ready || id < (lastEvent ?? 0) {
                        try await download()
                        kinds.insert("bookmark")
                    }
                    first = false
                }
                try await fetch(changedPosts) // failing, the stream starts again from the last batch applied
                if !kinds.isEmpty { changed(kinds) }
                changedPosts = []
                kinds = []
                lastEvent = id
                save()
            }
        }
    }

    /// Downloads each post as its own screen shows it, with every file that shows (images, videos, avatars), newest
    /// first, so the whole library reads offline; a post again once it changed. Posts saved meanwhile come in the next
    /// round. Only on Wi-Fi or another network that isn't metered: it stops when the network is, and goes on from there
    /// next time.
    func prefetch() async {
        // shortcut: the files of a deleted post stay until sign-out; collect them when storage use shows in Settings.
        defer { save() }
        var tried: [String: Int] = [:] // a post that failed waits for its next change or the next start
        while true {
            let wanted = posts.values.filter { downloaded[$0.id] != $0.revision && tried[$0.id] != $0.revision }
            if wanted.isEmpty { return }
            for post in wanted.sorted(by: { ($0.savedAt ?? "") > ($1.savedAt ?? "") }) {
                guard !Task.isCancelled else { return }
                tried[post.id] = post.revision
                var request = client.request("GET", "/api/bookmarks/" + URLPath.segment(post.id), query: [.init(name: "view", value: "detail")])
                request.allowsExpensiveNetworkAccess = false
                request.allowsConstrainedNetworkAccess = false
                do {
                    let (data, response) = try await client.session.data(for: request)
                    try BookmarkioClient.check(data, response)
                    for file in String(decoding: data, as: UTF8.self).matches(of: /\/media\/[0-9a-f]{64}/) {
                        try await store.media(String(file.output), metered: false)
                    }
                    try store.keep(answer: data, for: "/api/bookmarks/\(post.id)?view=detail") // as the post's web view asks for it
                    downloaded[post.id] = post.revision
                } catch {
                    if error.isUnreachable || (error as? URLError)?.networkUnavailableReason != nil { return }
                }
            }
        }
    }

    /// Counts every post as downloaded, so only later changes are fetched ahead.
    func skipPrefetch() {
        downloaded = posts.mapValues(\.revision)
        save()
    }

    private struct Event: Decodable {
        let type: String
        let id: String?
    }

    private func download() async throws {
        // A post deleted between two pages moves the next page up by one, over a post neither page has: the total
        // changes then, and the download starts again. What else changes meanwhile comes through the event stream.
        var all: [String: Bookmark] = [:]
        var offset = 0, total = Int.max
        while offset < total {
            let page = try await client.bookmarkPage([.init(name: "limit", value: "200"), .init(name: "offset", value: "\(offset)"), .init(name: "sort", value: "saved")])
            if offset > 0, page.total != total {
                all = [:]
                offset = 0
                continue
            }
            total = page.total
            for post in page.items { all[post.id] = pending(post) }
            if page.items.isEmpty { break }
            offset += page.items.count
        }
        let gone = posts.keys.filter { all[$0] == nil }
        posts = all
        ready = true
        changed(gone)
        Spotlight.index(Array(all.values))
    }

    /// Tells what shows the library, with the posts that changed or left for iOS's own search.
    private func changed(_ ids: some Collection<String> = []) {
        revision += 1
        save()
        Spotlight.index(ids.compactMap { posts[$0] })
        Spotlight.remove(ids.filter { posts[$0] == nil })
    }

    /// One write at a time, each of the library as it then is, so an older copy never lands on a newer one.
    private func save() {
        dirty = true
        guard saving == nil, ready else { return }
        saving = Task {
            while dirty {
                dirty = false
                let saved = Saved(lastEvent: lastEvent, posts: Array(posts.values), downloaded: downloaded), store = store
                await Task.detached(priority: .utility) { store.keep(saved, as: "library") }.value
            }
            saving = nil
        }
    }
}
