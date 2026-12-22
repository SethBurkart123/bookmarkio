import SwiftUI

/// One saved post in a list: where it's from and when, its title, a couple of lines of its text, and a thumbnail.
struct BookmarkRow: View {
    let bookmark: Bookmark
    @Environment(Account.self) private var account
    @Environment(\.dynamicTypeSize) private var textSize
    @ScaledMetric private var thumbnailSize = 68

    var body: some View {
        // The largest text sizes need the whole width, so the thumbnail goes below, as a banner.
        let layout = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(alignment: .top, spacing: 12))
        layout {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    PlatformBadge(plugin: bookmark.plugin, name: account.platformName(bookmark.plugin), size: 16)
                    Text(source)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    Spacer(minLength: 4)
                    if bookmark.archived == true { Image(systemName: "archivebox").accessibilityLabel("Archived") }
                    if let date = bookmark.savedDate {
                        Text(date.listStamp).monospacedDigit().layoutPriority(1)
                    }
                }
                .bookmarkioFont(.footnote)
                .foregroundStyle(.secondary)

                Text(bookmark.headline)
                    .bookmarkioFont(.body, weight: .semibold)
                    .foregroundStyle(.primary)
                    .lineLimit(textSize.isAccessibilitySize ? nil : 3)
                    .multilineTextAlignment(.leading)

                if let excerpt = bookmark.excerpt {
                    Text(excerpt)
                        .bookmarkioFont(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }

                if !bookmark.tags.isEmpty {
                    HStack(spacing: 6) {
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
                Color.clear
                    .frame(maxWidth: textSize.isAccessibilitySize ? .infinity : thumbnailSize)
                    .frame(height: thumbnailSize)
                    .overlay { RemoteImage(reference: reference, hidesBars: bookmark.plugin == "youtube") }
                    .clipShape(.rect(cornerRadius: 10, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(.separator, lineWidth: 0.5)
                        if thumbnail.type == "video" {
                            Image(systemName: "play.fill").font(.caption).foregroundStyle(.white).shadow(radius: 2)
                        }
                    }
                    .padding(.top, textSize.isAccessibilitySize ? 0 : 20)
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }

    private var source: String {
        let platform = bookmark.plugin == "web" ? bookmark.host : account.platformName(bookmark.plugin)
        if let author = bookmark.byline { return "\(author) · \(platform)" }
        return platform
    }
}

/// Where in a post's video a search matched: the time and the words said there. It opens the post at that moment.
struct MomentButton: View {
    let moment: Moment
    let words: String
    let open: () -> Void

    var body: some View {
        let time = Duration.seconds(Int(moment.start)).formatted(.time(pattern: .minuteSecond))
        Button(action: open) {
            Text("\(Text(time).monospacedDigit().foregroundStyle(.tint))  \(Text(quote))")
                .bookmarkioFont(.footnote)
                .foregroundStyle(Color.secondary) // a plain .secondary would be a shade of the button's tint
                .multilineTextAlignment(.leading)
                .lineLimit(2)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .topLeading)
                .contentShape(.rect)
        }
        .buttonStyle(.borderless)
        .accessibilityLabel("Play from \(time): \(moment.text)")
    }

    private var quote: AttributedString {
        var quote = AttributedString("…\(moment.text)…")
        for word in words.split(whereSeparator: { !$0.isLetter && !$0.isNumber }) where word.count > 1 {
            var from = quote.startIndex
            while let match = quote[from...].range(of: word, options: [.caseInsensitive, .diacriticInsensitive]) {
                quote[match].foregroundColor = Color.primary
                quote[match].backgroundColor = .accentColor.opacity(0.2)
                from = match.upperBound
            }
        }
        return quote
    }
}

/// A tag as the desktop shows it: a quiet pill.
struct TagChip: View {
    let name: String
    @Environment(Account.self) private var account

    var body: some View {
        let tag = account.facets?.tags.first { $0.name == name }
        let tint = tag?.tint.map(Color.init) ?? .secondary
        HStack(spacing: 4) {
            if let symbol = tag?.symbol { Image(systemName: symbol).imageScale(.small).accessibilityHidden(true) }
            Text(name).lineLimit(1)
        }
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(tint.opacity(0.15), in: .capsule)
            .foregroundStyle(tint.mix(with: .primary, by: 0.4)) // a pale colour alone is too faint to read
    }
}
