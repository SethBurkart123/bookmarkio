import Foundation
import Observation

/// Every post this account saved, kept on this device: library lists filter and sort it here, so they show at once and
/// without a connection. After the first download, the server's event stream says which posts changed, from where the
/// last run left off.
@MainActor @Observable
final class Library {
    private(set) var posts: [String: Bookmark] = [:]
    /// Bumped on every change, so the lists showing it work theirs out again.
    private(set) var revision = 0
    /// True once a whole copy is here; until then lists ask the server.
    private(set) var ready = false
    @ObservationIgnored private var lastEvent: Int?
    /// Each post whose screen and files are on this device, by the revision they were downloaded at.
    @ObservationIgnored private var downloaded: [String: Int] = [:]
    @ObservationIgnored private let client: BookmarkioClient
    @ObservationIgnored private let file: URL

    private struct Saved: Codable {
        var lastEvent: Int?
        var posts: [Bookmark]
        var downloaded: [String: Int]
    }

    init(client: BookmarkioClient) {
        self.client = client
        file = client.folder.appending(path: "library.json")
        // shortcut: the whole library is one JSON file read at launch; move to SQLite once libraries reach tens of thousands.
        if let data = try? Data(contentsOf: file), let saved = try? JSONDecoder().decode(Saved.self, from: data) {
            posts = Dictionary(saved.posts.map { ($0.id, $0) }, uniquingKeysWith: { $1 })
            lastEvent = saved.lastEvent
            downloaded = saved.downloaded
            ready = true
        }
    }

    /// What the server's list would answer for this query (without search text): the same filters and sorts.
    func posts(matching query: LibraryQuery) -> [Bookmark] {
        let found = posts.values.filter { post in
            (query.status == .all || (post.archived == true) == (query.status == .archive))
                && (query.plugin.map { post.scopes?.contains($0) ?? (post.plugin == $0) } ?? true)
                && (query.tag.map { post.tags.contains($0) } ?? true)
        }
        let ascending = query.sort == .title || query.sort == .author
        let keyed = found.map { post -> (String, Bookmark) in
            switch query.sort {
            case .saved: (post.savedAt ?? "", post)
            case .posted: (post.createdAt ?? "", post)
            case .title: (((post.title?.isEmpty == false ? post.title : post.text) ?? "").lowercased(), post)
            case .author: ((post.author ?? "").lowercased(), post)
            }
        }
        return keyed.sorted { a, b in a.0 == b.0 ? (a.1.id < b.1.id) == ascending : (a.0 < b.0) == ascending }.map(\.1)
    }

    func put(_ post: Bookmark) {
        posts[post.id] = post
        changed()
    }

    func remove(_ id: String) {
        guard posts.removeValue(forKey: id) != nil else { return }
        changed()
    }

    /// Takes these posts again from the server; one it no longer has leaves.
    func fetch(_ ids: some Collection<String>) async throws {
        // shortcut: one request per post; a long time offline with thousands of changes downloads everything instead.
        if ids.count > 200 { try await download(); return }
        for id in ids {
            do { posts[id] = try await client.bookmark(id: id) } catch let error as ServerError where error.status == 404 {
                posts[id] = nil
            }
        }
        if !ids.isEmpty { changed() }
    }

    /// Keeps this copy in step with the server until cancelled or cut off: downloads it the first time, then applies
    /// what the event stream says changed. The kinds of change in each batch ("bookmark", "tags", "page") go to `changed`.
    func follow(changed: (Set<String>) -> Void) async throws {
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
                // The first id is where the stream starts. Below where this copy got to, the server started over (a new
                // database, a restored backup) and can't say what changed: everything comes down again.
                if first, !ready || id < (lastEvent ?? 0) {
                    try await download()
                    kinds.insert("bookmark")
                }
                first = false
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
                    client.keepAnswer(data, for: "/api/bookmarks/\(post.id)?view=detail") // as the post's web view asks for it
                    for file in String(decoding: data, as: UTF8.self).matches(of: /\/media\/[0-9a-f]{64}/) {
                        try await client.keepMedia(String(file.output), metered: false)
                    }
                    downloaded[post.id] = post.revision
                } catch let error as URLError where error.networkUnavailableReason != nil || error.code == .cannotConnectToHost {
                    return
                } catch {}
            }
        }
    }

    private struct Event: Decodable {
        let type: String
        let id: String?
    }

    private func download() async throws {
        var all: [String: Bookmark] = [:]
        var offset = 0
        while true {
            let page = try await client.bookmarks([.init(name: "limit", value: "200"), .init(name: "offset", value: "\(offset)"), .init(name: "sort", value: "saved")])
            for post in page { all[post.id] = post }
            offset += page.count
            if page.count < 200 { break }
        }
        posts = all
        ready = true
        changed()
    }

    private func changed() {
        revision += 1
        save()
    }

    private func save() {
        let saved = Saved(lastEvent: lastEvent, posts: Array(posts.values), downloaded: downloaded), file = file
        Task.detached(priority: .utility) { try? JSONEncoder().encode(saved).write(to: file, options: .atomic) }
    }
}
