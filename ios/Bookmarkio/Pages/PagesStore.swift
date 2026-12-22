import SwiftUI

/// Every page, as the desktop's sidebar tree has them: kept on this device by id, sorted by position among siblings.
@MainActor @Observable
final class PagesStore {
    private(set) var pages: [PageSummary] = []
    /// Pages other people on the server shared with this account; empty on a server without accounts.
    private(set) var shared: [SharedPage] = []
    /// Whether there is a tree to show, from the server or from the last run.
    private(set) var loaded = false
    /// Bumped on every change, for lists the server answers from its own copy (search).
    private(set) var revision = 0
    @ObservationIgnored private var reloads = 0
    @ObservationIgnored private let client: BookmarkioClient
    @ObservationIgnored private let store: DeviceStore

    init(client: BookmarkioClient, store: DeviceStore) {
        self.client = client
        self.store = store
        if let kept: [PageSummary] = store.value("pages") {
            pages = kept
            shared = store.value("shared-pages") ?? []
            loaded = true
        }
    }

    func reload() async throws {
        reloads += 1
        let mine = reloads
        async let own = client.pages()
        async let others = client.sharedPages()
        let next = try await own
        guard mine == reloads else { return } // a later reload, or a change made here, knows better
        set(next)
        do { shared = try await others } catch let error as ServerError where error.status == 404 { shared = [] }
        store.keep(shared, as: "shared-pages")
    }

    private func set(_ next: [PageSummary]) {
        reloads += 1 // an answer on its way was asked for before this
        pages = next
        loaded = true
        revision += 1
        store.keep(next, as: "pages")
    }

    func page(_ id: String) -> PageSummary? { pages.first { $0.id == id } }

    func children(of folder: String?) -> [PageSummary] {
        pages.filter { $0.parentId == folder }.sorted {
            ($0.position ?? 0, $0.createdAt ?? "", $0.id) < ($1.position ?? 0, $1.createdAt ?? "", $1.id)
        }
    }

    func count(in folder: String) -> Int { pages.filter { $0.parentId == folder }.count }

    @discardableResult
    func create(in folder: String?, kind: String? = nil, title: String = "") async throws -> PageSummary {
        var body: [String: Any] = ["title": title]
        if let folder { body["parentId"] = folder }
        if let kind { body["kind"] = kind }
        let made = try await client.createPage(body)
        set(pages.filter { $0.id != made.id } + [made])
        return made
    }

    func rename(_ page: PageSummary, to title: String) async throws {
        replace(try await client.updatePage(id: page.id, ["title": title]))
    }

    func move(_ page: PageSummary, to folder: String?) async throws {
        replace(try await client.updatePage(id: page.id, ["parentId": folder.map { $0 as Any } ?? NSNull()]))
    }

    private func replace(_ page: PageSummary) {
        set(pages.map { $0.id == page.id ? page : $0 })
    }

    /// The page and everything inside it.
    func delete(_ id: String) async throws {
        let removed = try await client.deletePage(id: id)
        set(pages.filter { !removed.contains($0.id) })
    }

    /// Folders a page can move into: every folder but the page itself and what is under it.
    func folders(excluding page: PageSummary) -> [PageSummary] {
        var blocked: Set<String> = [page.id]
        var grew = true
        while grew {
            grew = false
            for p in pages where p.parentId.map(blocked.contains) == true && !blocked.contains(p.id) {
                blocked.insert(p.id)
                grew = true
            }
        }
        return pages.filter { $0.isFolder && !blocked.contains($0.id) }.sorted { $0.displayTitle.localizedStandardCompare($1.displayTitle) == .orderedAscending }
    }
}
