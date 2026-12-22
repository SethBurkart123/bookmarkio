import AppIntents
import WidgetKit

// What Shortcuts, Siri and Spotlight can do with the library without opening the app.

struct BookmarkEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Post"
    static let defaultQuery = BookmarkEntityQuery()

    let id: String
    @Property(title: "Title") var title: String
    @Property(title: "Link") var link: URL?
    @Property(title: "Author") var author: String?
    @Property(title: "Tags") var tags: [String]

    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(title)", subtitle: "\(author ?? link?.host() ?? "")") }

    init(_ bookmark: Bookmark) {
        id = bookmark.id
        title = bookmark.headline
        link = bookmark.webURL
        author = bookmark.author
        tags = bookmark.tags
    }
}

struct BookmarkEntityQuery: EntityStringQuery {
    func entities(for ids: [String]) async throws -> [BookmarkEntity] {
        let client = try BookmarkioClient.signedIn()
        var found: [BookmarkEntity] = []
        for id in ids {
            // One deleted since the shortcut was made is left out; the rest still work.
            do { found.append(BookmarkEntity(try await client.bookmark(id: id))) } catch let error as ServerError where error.status == 404 {}
        }
        return found
    }

    func entities(matching text: String) async throws -> [BookmarkEntity] {
        try await BookmarkioClient.signedIn().bookmarkPage([.init(name: "q", value: text), .init(name: "limit", value: "20")]).items.map(BookmarkEntity.init)
    }

    func suggestedEntities() async throws -> [BookmarkEntity] {
        try await BookmarkioClient.signedIn().bookmarkPage([.init(name: "sort", value: "saved"), .init(name: "limit", value: "20")]).items.map(BookmarkEntity.init)
    }
}

struct PageEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Page"
    static let defaultQuery = PageEntityQuery()

    let id: String
    @Property(title: "Title") var title: String

    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(title)") }

    init(_ page: PageSummary) {
        id = page.id
        title = page.displayTitle
    }
}

struct PageEntityQuery: EntityStringQuery {
    func entities(for ids: [String]) async throws -> [PageEntity] {
        try await suggestedEntities().filter { ids.contains($0.id) }
    }

    func entities(matching text: String) async throws -> [PageEntity] {
        try await BookmarkioClient.signedIn().pages(matching: text).filter { !$0.isFolder }.map(PageEntity.init)
    }

    func suggestedEntities() async throws -> [PageEntity] {
        try await BookmarkioClient.signedIn().pages().filter { !$0.isFolder }.map(PageEntity.init)
    }
}

struct SaveLinkIntent: AppIntent {
    static let title: LocalizedStringResource = "Save Link"
    static let description = IntentDescription("Saves a web page to your Bookmarkio inbox.")

    @Parameter(title: "Link") var link: URL
    @Parameter(title: "Tags") var tags: [String]?
    @Parameter(title: "Note", inputOptions: .init(multiline: true)) var note: String?

    static var parameterSummary: some ParameterSummary {
        Summary("Save \(\.$link) to Bookmarkio") {
            \.$tags
            \.$note
        }
    }

    @MainActor func perform() async throws -> some IntentResult & ReturnsValue<BookmarkEntity> & ProvidesDialog {
        var fields: [String: Any] = ["url": link.absoluteString]
        if let tags, !tags.isEmpty { fields["tags"] = tags }
        if let note, !note.isEmpty { fields["note"] = note }
        let saved = try await BookmarkioClient.signedIn().addBookmark(fields)
        WidgetCenter.shared.reloadAllTimelines()
        return .result(value: BookmarkEntity(saved), dialog: "Saved \(saved.headline)")
    }
}

struct SearchLibraryIntent: AppIntent {
    static let title: LocalizedStringResource = "Search Library"
    static let description = IntentDescription("Finds saved posts by meaning and words.")

    @Parameter(title: "Search") var text: String

    static var parameterSummary: some ParameterSummary { Summary("Search Bookmarkio for \(\.$text)") }

    func perform() async throws -> some IntentResult & ReturnsValue<[BookmarkEntity]> & ProvidesDialog {
        let found = try await BookmarkEntityQuery().entities(matching: text)
        let titles = found.prefix(5).map(\.title).formatted(.list(type: .and, width: .narrow))
        return .result(value: found, dialog: found.isEmpty ? "No posts found for \(text)" : "\(titles)")
    }
}

struct OpenPostIntent: OpenIntent {
    static let title: LocalizedStringResource = "Open Post"
    @Parameter(title: "Post") var target: BookmarkEntity

    @MainActor func perform() async throws -> some IntentResult {
        Launch.shared.link = .bookmark(target.id)
        return .result()
    }
}

struct OpenPageIntent: OpenIntent {
    static let title: LocalizedStringResource = "Open Page"
    @Parameter(title: "Page") var target: PageEntity

    @MainActor func perform() async throws -> some IntentResult {
        Launch.shared.link = .page(target.id)
        return .result()
    }
}

struct BookmarkioShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: SaveLinkIntent(), phrases: ["Save a link to \(.applicationName)", "Save to \(.applicationName)"], shortTitle: "Save Link", systemImageName: "link.badge.plus")
        AppShortcut(intent: SearchLibraryIntent(), phrases: ["Search \(.applicationName)", "Search my \(.applicationName) library"], shortTitle: "Search Library", systemImageName: "magnifyingglass")
        AppShortcut(intent: OpenPageIntent(), phrases: ["Open a page in \(.applicationName)", "Open \(\.$target) in \(.applicationName)"], shortTitle: "Open Page", systemImageName: "doc.text")
        AppShortcut(intent: AddLinkIntent(), phrases: ["Add a link in \(.applicationName)"], shortTitle: "Add Link", systemImageName: "plus")
    }
}
