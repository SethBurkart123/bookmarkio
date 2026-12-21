import SwiftUI

/// Every page, as the desktop's sidebar tree has them: loaded once, kept by id, sorted by position among siblings.
@MainActor @Observable
final class PagesStore {
    private(set) var pages: [PageSummary] = []
    /// Pages other people on the server shared with this account; empty on a server without accounts.
    private(set) var shared: [SharedPage] = []
    private(set) var loaded = false

    func reload(client: BookmarkioClient) async throws {
        if !loaded, let kept: [PageSummary] = client.kept("pages") {
            pages = kept
            loaded = true
        }
        pages = try await client.pages()
        loaded = true
        client.keep(pages, as: "pages")
        shared = (try? await client.sharedPages()) ?? []
    }

    func children(of folder: String?) -> [PageSummary] {
        pages.filter { $0.parentId == folder }.sorted {
            ($0.position ?? 0, $0.createdAt ?? "", $0.id) < ($1.position ?? 0, $1.createdAt ?? "", $1.id)
        }
    }

    func count(in folder: String) -> Int { pages.filter { $0.parentId == folder }.count }

    @discardableResult
    func create(in folder: String?, kind: String? = nil, title: String = "", client: BookmarkioClient) async throws -> PageSummary {
        var body: [String: Any] = ["title": title]
        if let folder { body["parentId"] = folder }
        if let kind { body["kind"] = kind }
        let made = try await client.createPage(body)
        pages.append(made)
        return made
    }

    func rename(_ page: PageSummary, to title: String, client: BookmarkioClient) async throws {
        let updated = try await client.updatePage(id: page.id, ["title": title])
        if let i = pages.firstIndex(where: { $0.id == page.id }) { pages[i].title = updated.title }
    }

    func delete(_ page: PageSummary, client: BookmarkioClient) async throws {
        let removed = try await client.deletePage(id: page.id)
        pages.removeAll { removed.contains($0.id) }
    }

    func move(_ page: PageSummary, to folder: String?, client: BookmarkioClient) async throws {
        try await client.updatePage(id: page.id, ["parentId": folder.map { $0 as Any } ?? NSNull()])
        try await reload(client: client)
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
