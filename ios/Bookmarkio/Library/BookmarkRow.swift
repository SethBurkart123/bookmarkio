import SwiftUI

/// One saved post in a list: where it's from and when, its title, a couple of lines of its text, and a thumbnail.
struct BookmarkRow: View {
    let bookmark: Bookmark
    @Environment(Account.self) private var account

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    PlatformBadge(plugin: bookmark.plugin, name: account.platformName(bookmark.plugin), size: 16)
                    Text(source)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    Spacer(minLength: 4)
                    if let date = bookmark.savedDate {
                        Text(date.listStamp).monospacedDigit().layoutPriority(1)
                    }
                }
                .bookmarkioFont(.footnote)
                .foregroundStyle(.secondary)

                Text(bookmark.headline)
                    .bookmarkioFont(.body, weight: .semibold)
                    .foregroundStyle(.primary)
                    .lineLimit(3)
                    .multilineTextAlignment(.leading)

                if let excerpt = bookmark.excerpt {
                    Text(excerpt)
                        .bookmarkioFont(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }

                if !bookmark.tags.isEmpty || bookmark.archived == true {
                    HStack(spacing: 6) {
                        if bookmark.archived == true {
                            Label("Archived", systemImage: "archivebox").labelStyle(.iconOnly).foregroundStyle(.secondary)
                        }
                        ForEach(bookmark.tags.prefix(3), id: \.self) { tag in
                            TagChip(name: tag)
                        }
                        if bookmark.tags.count > 3 {
                            Text("+\(bookmark.tags.count - 3)").foregroundStyle(.secondary)
                        }
                    }
                    .bookmarkioFont(.caption, weight: .medium)
                    .padding(.top, 2)
                }
            }
            if let thumbnail = bookmark.thumbnail, let reference = bookmark.thumbnailReference {
                RemoteImage(reference: reference)
                    .frame(width: 68, height: 68)
                    .clipShape(.rect(cornerRadius: 10, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(.separator, lineWidth: 0.5)
                        if thumbnail.type == "video" {
                            Image(systemName: "play.fill").font(.caption).foregroundStyle(.white).shadow(radius: 2)
                        }
                    }
                    .padding(.top, 20)
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }

    private var source: String {
        let platform = bookmark.plugin == "web" ? bookmark.host : account.platformName(bookmark.plugin)
        if let author = bookmark.author, !author.isEmpty { return "\(author) · \(platform)" }
        return platform
    }
}

/// A tag as the desktop shows it: a quiet pill.
struct TagChip: View {
    let name: String
    @Environment(Account.self) private var account

    var body: some View {
        let tint = account.facets?.tags.first { $0.name == name }?.tint.map(Color.init) ?? .secondary
        Text(name)
            .lineLimit(1)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(tint.opacity(0.15), in: .capsule)
            .foregroundStyle(tint)
    }
}
