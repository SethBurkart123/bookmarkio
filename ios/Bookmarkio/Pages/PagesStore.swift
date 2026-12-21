import SwiftUI

/// Every page, as the desktop's sidebar tree has them: loaded once, kept by id, sorted by position among siblings.
@MainActor @Observable
final class PagesStore {
    struct Shared: Decodable, Identifiable, Hashable {
        let owner: Profile
        let page: String
        let role: String
        let title: String
        /// How the server addresses someone else's page: "<owner id>/<page id>".
        var id: String { owner.id + "/" + page }
    }

    private(set) var pages: [PageSummary] = []
    /// Pages other people on the server shared with this account; empty on a server without accounts.
    private(set) var shared: [Shared] = []
    private(set) var loaded = false

    func reload(client: BookmarkioClient) async throws {
        pages = try await client.get("/api/pages")
        loaded = true
        shared = (try? await client.get("/v1/shared")) ?? []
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
        let made: PageSummary = try await client.send("POST", "/api/pages", json: body)
        pages.append(made)
        return made
    }

    func rename(_ page: PageSummary, to title: String, client: BookmarkioClient) async throws {
        let updated: PageSummary = try await client.send("PATCH", "/api/pages/" + BookmarkActions.escape(page.id), json: ["title": title])
        if let i = pages.firstIndex(where: { $0.id == page.id }) { pages[i].title = updated.title }
    }

    func delete(_ page: PageSummary, client: BookmarkioClient) async throws {
        struct Removed: Decodable { let ids: [String] }
        let removed: Removed = try await client.send("DELETE", "/api/pages/" + BookmarkActions.escape(page.id))
        pages.removeAll { removed.ids.contains($0.id) }
    }

    func move(_ page: PageSummary, to folder: String?, client: BookmarkioClient) async throws {
        try await client.perform("PATCH", "/api/pages/" + BookmarkActions.escape(page.id), json: ["parentId": folder.map { $0 as Any } ?? NSNull()])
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
