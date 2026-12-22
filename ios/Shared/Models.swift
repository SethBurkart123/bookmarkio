import Foundation

// What the app reads from a Bookmarkio server. The server's own types are in src/contracts.ts; these decode only the
// fields the native screens use, and every field the server may leave out is optional, so a newer server still decodes.

/// GET /api/runtime: a server that answers with hosted == true speaks the sync API this app uses.
struct ServerRuntime: Decodable {
    let hosted: Bool
    let authenticated: Bool?
    let email: String?
    let registrationOpen: Bool?
    let passwordResetEnabled: Bool?
}

/// GET /v1/server (no sign-in needed): what the server is called and who may join. Older servers answer only /api/runtime.
struct ServerInfo: Decodable, Hashable {
    let name: String?
    let version: String?
    let registration: String? // "open", "invite" or "closed"
    let firstRun: Bool?
    let features: [String]?

    var registrationOpen: Bool { registration != "closed" }
    var inviteRequired: Bool { registration == "invite" && firstRun != true }
}

/// POST /v1/login and /v1/register.
struct SignedIn: Decodable {
    let email: String
    let token: String
    let user: Profile?
}

/// A person on the server, with the name and colour their carets show in shared pages.
struct Profile: Decodable, Hashable, Identifiable {
    let id: String
    let email: String
    var name: String
    var color: String
    let role: String?

    var isAdmin: Bool { role == "admin" }
}

struct SignedInDevice: Decodable, Identifiable, Hashable {
    let id: String
    let name: String
    let createdAt: Double
    let lastSeen: Double
    let current: Bool
}

struct Attachment: Codable, Hashable {
    let type: String
    /// Where it came from; a file only the server has names none.
    let url: String?
    /// The server's saved copy (a SHA-256), when it has one: served at /media/<path> even after the original is gone.
    let path: String?
    let poster: String?
    let width: Double?
    let height: Double?
    let duration: Double?
}

/// A part of a post's video that a search matched, in seconds, with what is said there.
struct Moment: Codable, Hashable {
    let start: Double
    let text: String
}

struct Bookmark: Codable, Identifiable, Hashable {
    let id: String
    /// Goes up with every change to the post on the server.
    let revision: Int
    let plugin: String
    let url: String
    let text: String?
    let title: String?
    let author: String?
    let savedAt: String?
    let createdAt: String?
    var archived: Bool?
    var tags: [String]
    let collections: [String]?
    /// Its platform and platform/collection: what the library's platform filter matches.
    let scopes: [String]?
    let attachments: [Attachment]?
    let note: String?
    let hasArticle: Bool?
    /// Only in search answers, the best first.
    let moments: [Moment]?

    enum CodingKeys: String, CodingKey {
        case id, revision, plugin, url, text, title, author, savedAt, createdAt, archived, tags, collections, scopes, attachments, note, hasArticle, moments
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        revision = try c.decodeIfPresent(Int.self, forKey: .revision) ?? 0
        plugin = try c.decode(String.self, forKey: .plugin)
        url = try c.decodeIfPresent(String.self, forKey: .url) ?? ""
        text = try c.decodeIfPresent(String.self, forKey: .text)
        title = try c.decodeIfPresent(String.self, forKey: .title)
        author = try c.decodeIfPresent(String.self, forKey: .author)
        savedAt = try c.decodeIfPresent(String.self, forKey: .savedAt)
        createdAt = try c.decodeIfPresent(String.self, forKey: .createdAt)
        archived = try c.decodeIfPresent(Bool.self, forKey: .archived)
        tags = try c.decodeIfPresent([String].self, forKey: .tags) ?? []
        collections = try c.decodeIfPresent([String].self, forKey: .collections)
        scopes = try c.decodeIfPresent([String].self, forKey: .scopes)
        attachments = try c.decodeIfPresent([Attachment].self, forKey: .attachments)
        note = try c.decodeIfPresent(String.self, forKey: .note)
        hasArticle = try c.decodeIfPresent(Bool.self, forKey: .hasArticle)
        moments = try c.decodeIfPresent([Moment].self, forKey: .moments)
    }

    /// Who it is by; the server sends an empty name for nobody.
    var byline: String? { author?.isEmpty == false ? author : nil }

    /// The line a list shows first: the title, else the start of the text, as the desktop's table does.
    var headline: String {
        if let title, !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return title }
        let words = (text ?? "").split(whereSeparator: \.isWhitespace).prefix(12).joined(separator: " ")
        return words.isEmpty ? host : words
    }

    /// The text under the headline, when the headline is the title.
    var excerpt: String? {
        guard let title, !title.isEmpty, let text else { return nil }
        let flat = text.split(whereSeparator: \.isNewline).joined(separator: " ").trimmingCharacters(in: .whitespaces)
        return flat.isEmpty ? nil : flat
    }

    /// The post's address on the web. A file saved to the library has a server path (/media/...) instead, and none.
    var webURL: URL? {
        guard let url = URL(string: url), let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https", url.host() != nil else { return nil }
        return url
    }

    var host: String {
        guard let host = URL(string: url)?.host() else { return url }
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }

    /// What a list row shows for the post: the server's saved image first, as desktop does, then the original.
    var thumbnailReference: String? {
        guard let thumbnail else { return nil }
        if thumbnail.type == "image", let path = thumbnail.path, path.count == 64, path.allSatisfy(\.isHexDigit) { return "/media/" + path }
        return thumbnail.poster ?? thumbnail.url
    }

    var thumbnail: Attachment? {
        attachments?.first { $0.type == "image" } ?? attachments?.first { $0.type == "video" && $0.poster != nil }
    }

    var savedDate: Date? { savedAt.flatMap(ISODate.parse) }
}

struct PageSummary: Codable, Identifiable, Hashable {
    let id: String
    let parentId: String?
    let kind: String?
    var title: String
    var icon: String?
    let position: Double?
    let createdAt: String?
    let updatedAt: String?
    let excerpt: String?

    var isFolder: Bool { kind == "folder" }
    var isDatabase: Bool { kind == "database" }
    var displayTitle: String { title.isEmpty ? "Untitled" : title }
    var updatedDate: Date? { updatedAt.flatMap(ISODate.parse) }
}

struct Facets: Codable {
    struct Platform: Codable, Hashable, Identifiable {
        let id: String
        let name: String
        let count: Int
        let collections: [Collection]

        /// Its collections, minus a lone one holding every post of the platform: it would only repeat the platform.
        var ownCollections: [Collection] {
            collections.count == 1 && collections[0].count == count ? [] : collections
        }
    }
    struct Collection: Codable, Hashable {
        let name: String
        let count: Int
    }
    struct Tag: Codable, Hashable, Identifiable {
        var name: String
        let count: Int
        var color: String?
        var icon: String?
        var id: String { name }
    }
    let plugins: [Platform]
    var tags: [Tag]
}

struct PluginInfo: Codable {
    let id: String
    /// Optional for the copy an older version of the app kept.
    let name: String?
    let site: URL?
    let loginUrl: URL?

    /// The page its icon comes from: its home page, else its login page; nil for the plain web.
    var iconPage: URL? {
        guard let page = site ?? loginUrl else { return nil }
        // A login page on another host (YouTube's is accounts.google.com) names the site it returns to in a query value.
        let returnTo = URLComponents(url: page, resolvingAgainstBaseURL: false)?.queryItems?.compactMap(\.value).first { $0.hasPrefix("http") }
        return returnTo.flatMap(URL.init(string:)) ?? page
    }
}

/// GET /api/accounts: one sign-in to a platform, synced by the desktop. A sync server knows fewer of these fields.
struct PlatformAccount: Decodable, Identifiable {
    struct Identity: Decodable { let name: String; let handle: String? }
    let id: String
    let plugin: String
    let count: Int?
    let label: String?
    let identity: Identity?
    let lastSyncedAt: String?

    var lastSynced: Date? { lastSyncedAt.flatMap(ISODate.parse) }

    /// "X (@ada)": the platform, then the user's own name for the account or who it is signed in as.
    func title(among plugins: [PluginInfo]) -> String {
        let platform = plugins.first { $0.id == plugin }?.name ?? plugin.capitalized
        guard let who = label ?? identity?.handle ?? identity?.name else { return platform }
        return "\(platform) (\(who))"
    }
}

/// GET /api/media/usage: bytes of saved media, in all and by account id.
struct MediaUsage: Decodable {
    let total: Int
    let accounts: [String: Int]
}

/// GET /api/media/policy: what gets downloaded.
struct MediaPolicy: Decodable {
    let enabled: Bool
    let images: Bool
    let videos: Bool
    let other: Bool
    let maxMb: Int
}

/// GET /api/search: the server's engines.
struct SearchSettings: Decodable {
    struct Engine: Decodable { let id: String; let name: String; let enabled: Bool }
    struct Reranker: Decodable { let id: String; let name: String }
    struct Semantic: Decodable {
        struct Model: Decodable { let name: String; let active: Bool }
        let models: [Model]
    }
    let engines: [Engine]
    let rerankers: [Reranker]
    let reranker: String?
    let semantic: Semantic
}

enum ISODate {
    static func parse(_ value: String) -> Date? {
        (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(value)) ?? (try? Date.ISO8601FormatStyle().parse(value))
    }
}
