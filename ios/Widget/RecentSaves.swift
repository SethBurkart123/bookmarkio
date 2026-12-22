import SwiftUI
import WidgetKit

@main
struct BookmarkioWidgets: WidgetBundle {
    var body: some Widget {
        RecentSaves()
        AddLinkControl()
    }
}

/// "Add Link" in Control Center, on the Lock Screen and on the Action button.
struct AddLinkControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "add-link") {
            ControlWidgetButton(action: AddLinkIntent()) { Label("Add Link", systemImage: "link.badge.plus") }
        }
        .displayName("Add Link")
        .description("Opens Bookmarkio ready to save a link.")
    }
}

struct RecentSaves: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "recent-saves", provider: SavesProvider()) { RecentSavesView(saves: $0) }
            .configurationDisplayName("Recent Saves")
            .description("The latest posts in your library.")
            .supportedFamilies([.systemSmall, .systemMedium])
    }
}

struct Saves: TimelineEntry, Codable {
    struct Post: Codable, Identifiable {
        let id: String
        let title: String
        let source: String
        let savedAt: Date?
        let picture: Data?
    }

    var date = Date.now
    var posts: [Post] = []
    /// Shown in place of posts.
    var message: String?
    /// Whose posts these are (`storeID`), so another account's never show in their place.
    var account: UUID?

    static let example = Saves(posts: [
        Post(id: "1", title: "How NAT traversal works", source: "tailscale.com", savedAt: .now, picture: nil),
        Post(id: "2", title: "Local-first software", source: "inkandswitch.com", savedAt: .now, picture: nil),
        Post(id: "3", title: "CRDTs: the hard parts", source: "youtube.com", savedAt: .now, picture: nil),
    ])
}

struct SavesProvider: TimelineProvider {
    func placeholder(in context: Context) -> Saves { .example }

    func getSnapshot(in context: Context, completion: @escaping @Sendable (Saves) -> Void) {
        if context.isPreview { return completion(.example) }
        Task { completion(await Self.load()) }
    }

    func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<Saves>) -> Void) {
        Task { completion(Timeline(entries: [await Self.load()], policy: .after(.now + 30 * 60))) }
    }

    /// The latest posts, or the ones it last got while the server can't be reached.
    private static func load() async -> Saves {
        guard let client = try? BookmarkioClient.signedIn() else { return Saves(message: "Open Bookmarkio to sign in") }
        let kept = URL.cachesDirectory.appending(path: "saves.json")
        do {
            var saves = Saves(account: client.storeID)
            for post in try await client.bookmarkPage([.init(name: "sort", value: "saved"), .init(name: "limit", value: "3")]).items {
                saves.posts.append(.init(id: post.id, title: post.headline, source: post.plugin == "files" ? "Files" : post.host, savedAt: post.savedDate, picture: await picture(of: post, client)))
            }
            if saves.posts.isEmpty { saves.message = "Nothing saved yet" }
            try? JSONEncoder().encode(saves).write(to: kept, options: .atomic)
            return saves
        } catch {
            if error.isUnreachable, let last = try? JSONDecoder().decode(Saves.self, from: Data(contentsOf: kept)), last.account == client.storeID { return last }
            return Saves(message: (error as? ServerError)?.signedOut == true ? "Open Bookmarkio to sign in" : error.localizedDescription)
        }
    }

    /// A widget gets about 30 MB, so a picture goes to disk and only its small copy is read into memory.
    private static func picture(of post: Bookmark, _ client: BookmarkioClient) async -> Data? {
        guard let reference = post.thumbnailReference, let file = try? await client.file(for: reference) else { return nil }
        defer { try? FileManager.default.removeItem(at: file) }
        guard let source = CGImageSourceCreateWithURL(file as CFURL, nil),
              let small = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                  kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 400,
              ] as CFDictionary) else { return nil }
        return UIImage(cgImage: small).jpegData(compressionQuality: 0.8)
    }
}

struct RecentSavesView: View {
    let saves: Saves
    @Environment(\.widgetFamily) private var family

    var body: some View {
        Group {
            if let message = saves.message {
                Text(message).bookmarkioFont(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
            } else if family == .systemSmall, let post = saves.posts.first {
                newest(post)
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(saves.posts) { post in Link(destination: AppLink.url(bookmark: post.id)) { row(post) } }
                    Spacer(minLength: 0)
                }
            }
        }
        .containerBackground(.background, for: .widget)
    }

    private func newest(_ post: Saves.Post) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if let picture = post.picture.flatMap(UIImage.init(data:)) {
                Color.clear.overlay { Image(uiImage: picture).resizable().scaledToFill() }.clipShape(.rect(cornerRadius: 10, style: .continuous))
            } else {
                Spacer(minLength: 0)
            }
            Text(post.title).bookmarkioFont(.subheadline, weight: .semibold).lineLimit(post.picture == nil ? 4 : 2)
            Text(post.source).bookmarkioFont(.caption).foregroundStyle(.secondary).lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .widgetURL(AppLink.url(bookmark: post.id))
    }

    private func row(_ post: Saves.Post) -> some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 1) {
                Text(post.title).bookmarkioFont(.footnote, weight: .semibold).lineLimit(1)
                Text(post.source).bookmarkioFont(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 0)
            if let picture = post.picture.flatMap(UIImage.init(data:)) {
                Image(uiImage: picture).resizable().scaledToFill().frame(width: 34, height: 34).clipShape(.rect(cornerRadius: 7, style: .continuous))
            }
        }
        .frame(height: 34)
    }
}
