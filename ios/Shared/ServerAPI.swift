import Foundation
import UniformTypeIdentifiers

// Every address the app asks the server for lives here, each behind a typed method, so the screens say what they
// want ("this page's sharing", "the next 40 posts") and never build a path. The web views reach the server on their
// own, through AppSchemeHandler.

// MARK: - Sharing types

/// Someone's access to a page, as the desktop's Share panel names it. Full access can also share it and change who has it.
enum ShareRole: String, Codable, CaseIterable, Identifiable, Hashable {
    case full, edit, comment, view

    var id: String { rawValue }

    var label: String {
        switch self {
        case .full: "Full access"
        case .edit: "Can edit"
        case .comment: "Can comment"
        case .view: "Can view"
        }
    }

    var help: String {
        switch self {
        case .full: "Edit, share and change who has access"
        case .edit: "Edit this page and the pages inside it"
        case .comment: "Read and comment"
        case .view: "Read only"
        }
    }
}

/// Which page, and whose: your own pages are "me", a page shared with you is addressed by its owner's account number.
/// In a route the two read "<page id>" and "<owner id>/<page id>".
struct PageAddress: Hashable {
    let owner: Int?
    let id: String

    init(owner: Int? = nil, id: String) {
        self.owner = owner
        self.id = id
    }

    /// "123/abc" is page abc of account 123; anything else is one of your own pages.
    init(route: String) {
        let parts = route.split(separator: "/", maxSplits: 1, omittingEmptySubsequences: false)
        if parts.count == 2, let owner = Int(parts[0]), !parts[1].isEmpty {
            self.init(owner: owner, id: String(parts[1]))
        } else {
            self.init(id: route)
        }
    }

    var isOwn: Bool { owner == nil }
    /// The form the web views and the app's routes use.
    var route: String { owner.map { "\($0)/\(id)" } ?? id }
    /// The form the server's sharing routes use.
    var path: String { (owner.map { String($0) } ?? "me") + "/" + URLPath.segment(id) }
}

struct PageRef: Codable, Hashable {
    let id: String
    let title: String
    let icon: String?

    /// The server leaves out the id of a page above that this person can't open.
    var displayTitle: String { id.isEmpty ? "a page above" : title.isEmpty ? "Untitled" : title }
}

/// GET /v1/links/<token>[/<page>]: a page opened by its link.
struct LinkedPage: Decodable {
    let page: PageRef
}

/// GET /v1/shared-pages: a page someone else shared with this account.
struct SharedPage: Codable, Hashable, Identifiable {
    let ownerId: Int
    let ownerEmail: String
    let role: ShareRole
    let page: PageRef

    var address: PageAddress { PageAddress(owner: ownerId, id: page.id) }
    var id: String { address.route }
}

/// GET /v1/page-access/<owner>/<page>: the Share panel for one page, as the person looking sees it.
struct PageAccessPanel: Decodable {
    struct You: Decodable { let email: String; let role: ShareRole; let owner: Bool }
    struct Owner: Decodable { let email: String; let name: String?; let color: String? }
    struct Person: Decodable, Identifiable, Hashable {
        let email: String
        let name: String?
        let color: String?
        /// A ShareRole, or "none" where a parent page's invite was taken away here.
        let role: String
        let inheritedFrom: PageRef?
        let pending: Bool
        let you: Bool
        /// What a page above gives them, where this page says otherwise.
        let overrides: Above?

        var id: String { email }
        var shareRole: ShareRole? { ShareRole(rawValue: role) }
    }
    struct General: Decodable {
        /// "invited" (only the people listed) or "link" (anyone with the link).
        let audience: String
        let role: ShareRole
        let expired: Bool
        let inheritedFrom: PageRef?
        let link: String?
        let expiresAt: Double?
        /// This page sets its own general access and has a page above to follow instead.
        let canInherit: Bool

        var expiry: String {
            guard let expiresAt else { return "Never" }
            if expired { return "Expired" }
            let days = Int(ceil((expiresAt / 1000 - Date.now.timeIntervalSince1970) / 86_400))
            return days <= 1 ? "In less than a day" : "In \(days) days"
        }
    }
    struct Above: Decodable, Hashable { let title: String; let role: ShareRole }
    struct Page: Decodable { let `private`: Bool; let privateFrom: PageRef? }
    struct Setting: Decodable { let value: Bool; let inheritedFrom: PageRef? }
    /// A page inside that has people or general access of its own.
    struct Below: Decodable, Identifiable {
        let page: PageRef
        let people: Int
        let general: Bool

        var id: String { page.id }
        var summary: String {
            [people == 0 ? nil : "\(people) \(people == 1 ? "person" : "people") set here", general ? "Own general access" : nil]
                .compactMap { $0 }.joined(separator: " · ")
        }
    }

    let you: You
    let owner: Owner
    let canManage: Bool
    let canInvite: Bool
    let people: [Person]
    let general: General
    let pageUrl: String
    let page: Page
    /// The roles this person may hand on.
    let grantable: [ShareRole]
    let editorsCanShare: Setting
    let overrides: [Below]
}

/// A page put on the web read-only, at /api/device-sync/shares.
struct Publication: Decodable, Identifiable {
    let id: String
    let kind: String
    let targetId: String
    var title: String
    var slug: String
    var includeNotes: Bool
    let url: String
}

// MARK: - Clips

enum ClipDestination {
    case page(String)
    case new(title: String)
}

// MARK: - Tag types

/// GET /api/creators: an author on one platform, and how many saved posts are theirs.
struct Creator: Decodable, Hashable, Identifiable {
    let plugin: String
    let author: String
    let count: Int
    let avatar: String?

    var id: [String] { [plugin, author] }
}

/// GET /api/auto-tags: an untagged post and the tag that fits it best.
struct TagSuggestion: Decodable, Hashable, Identifiable {
    let id: String
    let title: String
    let tag: String
}

// MARK: - Admin types

struct AdminSettings: Decodable {
    var name: String
    var registration: String
    let registrationLocked: Bool
}

struct ServerMember: Decodable, Identifiable {
    let id: String
    let email: String
    let name: String
    let color: String
    let role: String

    var isAdmin: Bool { role == "admin" }
}

struct InviteCode: Decodable, Identifiable {
    let id: String
    let hint: String?
    let code: String?
    let expires: Double?
    let uses: Int?
    let maxUses: Int?
}

// MARK: - Calls

// A call that takes a [String: Any] body runs on the caller's actor, as send and perform do, so the body never crosses.
extension BookmarkioClient {
    // Library

    /// A page of matching posts, and how many match in all.
    func bookmarkPage(_ query: [URLQueryItem]) async throws -> (items: [Bookmark], total: Int) {
        let (data, response) = try await session.data(for: request("GET", "/api/bookmarks", query: query))
        try Self.check(data, response)
        let items = try JSONDecoder().decode([Bookmark].self, from: data)
        let total = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "X-Total-Count").flatMap(Int.init)
        return (items, total ?? items.count)
    }

    func bookmark(id: String) async throws -> Bookmark {
        try await get("/api/bookmarks/" + URLPath.segment(id), query: [.init(name: "view", value: "card")])
    }

    /// Saves a link, with its tags (comma separated) and a note if there are any.
    @discardableResult
    func addBookmark(_ link: URL, tags: String, note: String) async throws -> Bookmark {
        var body: [String: Any] = ["url": link.absoluteString]
        let names = tags.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        if !names.isEmpty { body["tags"] = names }
        if !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { body["note"] = note }
        return try await send("POST", "/api/bookmarks", json: body)
    }

    /// Saves a file as a post. The form is written to disk and sent from there, so a video never sits in memory.
    func upload(_ file: URL, tags: String, note: String, progress: @escaping @Sendable (Double) -> Void) async throws -> [Bookmark] {
        // The server's own limit (sync-server/hosted-library.ts), checked here so a long video isn't sent to be refused.
        if try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0 > 100 << 20 {
            throw ServerError(status: 413, message: "\(file.lastPathComponent) is over 100 MB")
        }
        let boundary = UUID().uuidString
        let form = URL.temporaryDirectory.appending(path: boundary)
        defer { try? FileManager.default.removeItem(at: form) }
        try Self.write(form: form, boundary: boundary, file: file, fields: ["tags": tags, "note": note])
        var request = request("POST", "/api/files")
        request.httpBody = nil
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        let (data, response) = try await session.upload(for: request, fromFile: form, delegate: UploadProgress(progress))
        try Self.check(data, response)
        return try JSONDecoder().decode([Bookmark].self, from: data)
    }

    private static func write(form: URL, boundary: String, file: URL, fields: [String: String]) throws {
        try Data().write(to: form)
        let out = try FileHandle(forWritingTo: form), source = try FileHandle(forReadingFrom: file)
        defer {
            try? out.close()
            try? source.close()
        }
        func write(_ text: String) throws { try out.write(contentsOf: Data(text.utf8)) }
        for (name, value) in fields where !value.isEmpty {
            try write("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n")
        }
        let name = String(file.lastPathComponent.map { $0 == "\"" || $0.isNewline ? "'" : $0 })
        let type = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        try write("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(name)\"\r\nContent-Type: \(type)\r\n\r\n")
        while try autoreleasepool(invoking: {
            guard let chunk = try source.read(upToCount: 1 << 20), !chunk.isEmpty else { return false }
            try out.write(contentsOf: chunk)
            return true
        }) {}
        try write("\r\n--\(boundary)--\r\n")
    }

    /// Archives, tags or deletes posts. Tags go as added and removed, so one another device added meanwhile stays.
    func editBookmarks(ids: [String], archived: Bool?, addTags: [String], removeTags: [String], delete: Bool) async throws {
        var body: [String: Any] = ["ids": ids]
        if let archived { body["archived"] = archived }
        if !addTags.isEmpty { body["addTags"] = addTags }
        if !removeTags.isEmpty { body["removeTags"] = removeTags }
        if delete { body["delete"] = true }
        try await perform("POST", "/api/bookmarks/bulk", json: body)
    }

    /// Quotes a moment of a post's transcript into a page, or a new page of this title; answers the page's id.
    func clip(_ text: String, at seconds: Int, of bookmark: String, to destination: ClipDestination) async throws -> String {
        struct Clipped: Decodable { struct Page: Decodable { let id: String }; let page: Page }
        let target = switch destination {
        case let .page(id): ["kind": "page", "id": id]
        case let .new(title): ["kind": "new", "title": title]
        }
        let out: Clipped = try await send("POST", "/api/bookmarks/" + URLPath.segment(bookmark) + "/clips",
                                          json: ["text": text, "seconds": seconds, "destination": target])
        return out.page.id
    }

    func creators(matching text: String) async throws -> [Creator] {
        try await get("/api/creators", query: [.init(name: "q", value: text), .init(name: "limit", value: "50")])
    }

    /// A tag's colour and icon (nil clears one), and its new name when `newName` differs.
    func saveTag(_ name: String, as newName: String, color: String?, icon: String?) async throws {
        var body: [String: Any] = ["color": color ?? NSNull(), "icon": icon ?? NSNull()]
        if newName != name { body["name"] = newName }
        try await perform(newName == name ? "PUT" : "PATCH", "/api/tags/" + URLPath.segment(name), json: body)
    }

    func deleteTag(_ name: String) async throws {
        try await perform("DELETE", "/api/tags/" + URLPath.segment(name))
    }

    func tagSuggestions() async throws -> [TagSuggestion] {
        try await get("/api/auto-tags")
    }

    func accept(_ suggestions: [TagSuggestion]) async throws {
        try await perform("POST", "/api/auto-tags", json: ["suggestions": suggestions.map { ["id": $0.id, "tag": $0.tag] }])
    }

    func facets() async throws -> Facets {
        try await get("/api/facets")
    }

    func plugins() async throws -> [PluginInfo] {
        try await get("/api/plugins")
    }

    // What the desktop sets up, read only here

    func accounts() async throws -> [PlatformAccount] {
        try await get("/api/accounts")
    }

    func mediaUsage() async throws -> MediaUsage {
        try await get("/api/media/usage")
    }

    func mediaPolicy() async throws -> MediaPolicy {
        try await get("/api/media/policy")
    }

    func searchSettings() async throws -> SearchSettings {
        try await get("/api/search")
    }

    // Your pages

    func pages(matching text: String? = nil) async throws -> [PageSummary] {
        try await get("/api/pages", query: text.map { [URLQueryItem(name: "q", value: $0)] } ?? [])
    }

    nonisolated(nonsending) func createPage(_ fields: [String: Any]) async throws -> PageSummary {
        try await send("POST", "/api/pages", json: fields)
    }

    /// Title, icon or parentId (NSNull for the top level).
    @discardableResult
    nonisolated(nonsending) func updatePage(id: String, _ fields: [String: Any]) async throws -> PageSummary {
        try await send("PATCH", "/api/pages/" + URLPath.segment(id), json: fields)
    }

    /// Adds a mention of a post as the page's last line; the revision keeps an edit made meanwhile from being overwritten.
    func mention(bookmark id: String, inPage page: String) async throws {
        struct Document: Decodable { let markdown: String; let revision: Int? }
        let doc: Document = try await get("/api/pages/" + URLPath.segment(page))
        // What ends or splits a reference is encoded in it, as encode does in sync-server/page-model.ts.
        let reference = id.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "%]|").union(.whitespacesAndNewlines).inverted) ?? id
        let markdown = doc.markdown.trimmingCharacters(in: .newlines) + "\n\n[[bookmark:\(reference)]]\n"
        try await updatePage(id: page, ["markdown": markdown, "revision": doc.revision ?? 0])
    }

    /// Deletes the page and what is inside it; answers every id that went.
    @discardableResult
    func deletePage(id: String) async throws -> [String] {
        struct Removed: Decodable { let ids: [String] }
        let removed: Removed = try await send("DELETE", "/api/pages/" + URLPath.segment(id))
        return removed.ids
    }

    // Databases

    func database(id: String) async throws -> DatabasePage {
        try await get("/api/pages/" + URLPath.segment(id))
    }

    /// Sets some of a row's values, by property id.
    func setValues(_ values: [String: PropertyValue], of row: DatabaseRow) async throws {
        try await editDatabase(id: row.database) { database in
            var rows = database["values"] as? [String: [String: Any]] ?? [:]
            rows[row.key, default: [:]].merge(values.mapValues(\.json)) { $1 }
            database["values"] = rows
            database["properties"] = (database["properties"] as? [[String: Any]])?.map { DatabaseProperty.adding(values, to: $0) }
        }
    }

    /// Adds a post to a database by hand, as the desktop's Add does (ui/notes/database/database.tsx).
    func add(bookmark id: String, toDatabase page: String) async throws {
        try await editDatabase(id: page) { database in
            let items = database["items"] as? [String] ?? []
            if !items.contains(id) { database["items"] = items + [id] }
            database["removed"] = (database["removed"] as? [String])?.filter { $0 != id }
        }
    }

    /// Makes a change on the server's newest copy: when another save gets in between, it is made again on that one, as
    /// the desktop does (ui/notes/database/store.ts). The rest goes back as it came.
    private func editDatabase(id: String, _ change: (inout [String: Any]) -> Void) async throws {
        let path = "/api/pages/" + URLPath.segment(id)
        while true {
            let (data, response) = try await session.data(for: request("GET", path))
            try Self.check(data, response)
            guard let page = try JSONSerialization.jsonObject(with: data) as? [String: Any], var database = page["database"] as? [String: Any] else {
                throw ServerError(status: 0, message: "This page isn't a database.")
            }
            change(&database)
            do {
                return try await perform("PATCH", path, json: ["database": database, "databaseRevision": page["databaseRevision"] ?? 0])
            } catch let error as ServerError where error.status == 409 {}
        }
    }

    // Sharing pages with people on this server

    func sharedPages() async throws -> [SharedPage] {
        try await get("/v1/shared-pages")
    }

    func pageAccess(_ page: PageAddress) async throws -> PageAccessPanel {
        try await get("/v1/page-access/" + page.path)
    }

    func invite(_ emails: [String], as role: ShareRole, to page: PageAddress) async throws -> PageAccessPanel {
        try await send("POST", "/v1/page-access/" + page.path + "/invite", json: ["emails": emails, "role": role.rawValue])
    }

    /// A role for someone, "remove" to take them off this page, or "inherit" for what a page above says.
    func setAccess(_ role: String, for email: String, on page: PageAddress) async throws -> PageAccessPanel {
        try await send("PATCH", "/v1/page-access/" + page.path + "/members", json: ["email": email, "role": role])
    }

    /// Who can open the page without an invite: audience ("invited" or "link"), the link's role, expires ("never",
    /// "1d", "7d" or "30d"), or inherit: true to follow the page above.
    nonisolated(nonsending) func setGeneralAccess(_ change: [String: Any], on page: PageAddress) async throws -> PageAccessPanel {
        try await send("PATCH", "/v1/page-access/" + page.path + "/general", json: change)
    }

    func setEditorsCanShare(_ on: Bool, on page: PageAddress) async throws -> PageAccessPanel {
        try await send("PATCH", "/v1/page-access/" + page.path + "/settings", json: ["editorsCanShare": on])
    }

    /// Has a page inside follow this one again.
    func restore(_ inside: String, under page: PageAddress) async throws -> PageAccessPanel {
        try await send("POST", "/v1/page-access/" + page.path + "/restore", json: ["page": inside])
    }

    /// Takes yourself off a page shared with you.
    func leave(_ page: PageAddress) async throws {
        try await perform("POST", "/v1/page-access/" + page.path + "/leave")
    }

    func linkedPage(token: String, page: String?) async throws -> LinkedPage {
        try await get("/v1/links/" + token + (page.map { "/" + URLPath.segment($0) } ?? ""))
    }

    func resetLink(on page: PageAddress) async throws -> PageAccessPanel {
        try await send("POST", "/v1/page-access/" + page.path + "/reset-link")
    }

    // Publishing to the web

    func publications() async throws -> [Publication] {
        try await get("/api/device-sync/shares")
    }

    func publish(pageID: String, title: String) async throws -> Publication {
        try await send("POST", "/api/device-sync/shares", json: ["kind": "page", "targetId": pageID, "title": title])
    }

    /// slug or includeNotes.
    nonisolated(nonsending) func updatePublication(id: String, _ change: [String: Any]) async throws -> Publication {
        try await send("PATCH", "/api/device-sync/shares/" + URLPath.segment(id), json: change)
    }

    func unpublish(id: String) async throws {
        try await perform("DELETE", "/api/device-sync/shares/" + URLPath.segment(id))
    }

    // Before signing in

    static func passwordResetEnabled(server: URL) async -> Bool {
        guard let (data, _) = try? await URLSession.shared.data(from: server.appending(path: "api/runtime")) else { return false }
        return (try? JSONDecoder().decode(ServerRuntime.self, from: data))?.passwordResetEnabled == true
    }

    static func requestPasswordReset(server: URL, email: String) async throws {
        _ = try await post(server, "v1/password-reset/request", ["email": email])
    }

    static func resetPassword(server: URL, token: String, newPassword: String) async throws {
        _ = try await post(server, "v1/password-reset/confirm", ["token": token, "newPassword": newPassword])
    }

    // Your account

    /// The server ends every session of the account, this one included.
    func changePassword(_ password: String, to newPassword: String) async throws {
        try await perform("POST", "/v1/password", json: ["password": password, "newPassword": newPassword])
    }

    /// Takes the account's library and pages off the server.
    func deleteAccount(password: String) async throws {
        try await perform("DELETE", "/v1/account", json: ["password": password])
    }

    func me() async throws -> Profile {
        try await get("/v1/me")
    }

    func updateMe(name: String, color: String) async throws -> Profile {
        try await send("PATCH", "/v1/me", json: ["name": name, "color": color])
    }

    func devices() async throws -> [SignedInDevice] {
        try await get("/v1/devices")
    }

    func signOutDevice(id: String) async throws {
        try await perform("DELETE", "/v1/devices/" + URLPath.segment(id))
    }

    // Running the server (admins)

    func adminSettings() async throws -> AdminSettings {
        try await get("/v1/admin/settings")
    }

    /// name or registration ("open", "invite" or "closed").
    nonisolated(nonsending) func updateAdminSettings(_ change: [String: Any]) async throws -> AdminSettings {
        try await send("PATCH", "/v1/admin/settings", json: change)
    }

    func members() async throws -> [ServerMember] {
        try await get("/v1/admin/users")
    }

    /// "admin" or "member"; answers everyone on the server.
    func setMemberRole(_ role: String, id: String) async throws -> [ServerMember] {
        try await send("PATCH", "/v1/admin/users/" + URLPath.segment(id), json: ["role": role])
    }

    func removeMember(id: String) async throws {
        try await perform("DELETE", "/v1/admin/users/" + URLPath.segment(id))
    }

    func inviteCodes() async throws -> [InviteCode] {
        try await get("/v1/admin/invites")
    }

    /// A one-person code that lasts a week; its code is shown this once.
    func createInviteCode() async throws -> InviteCode {
        try await send("POST", "/v1/admin/invites", json: ["maxUses": 1, "days": 7])
    }

    func revokeInviteCode(id: String) async throws {
        try await perform("DELETE", "/v1/admin/invites/" + URLPath.segment(id))
    }
}

private final class UploadProgress: NSObject, URLSessionTaskDelegate {
    let sent: @Sendable (Double) -> Void

    init(_ sent: @escaping @Sendable (Double) -> Void) { self.sent = sent }

    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytes: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        guard totalBytesExpectedToSend > 0 else { return }
        sent(Double(totalBytesSent) / Double(totalBytesExpectedToSend))
    }
}
