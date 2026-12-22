import SwiftUI

/// Posts as cards, their picture first: desktop's grid, two across on a phone and more where there's room.
struct BookmarkGrid: View {
    let feed: BookmarkFeed
    @Binding var picked: Set<Route>
    let menu: (Bookmark) -> BookmarkMenu
    let more: () -> Void
    @Environment(\.openRoute) private var openRoute
    @Environment(\.routeSelection) private var selection
    @Environment(\.editMode) private var editMode
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        ScrollView {
            // Large text needs the whole width to say anything.
            LazyVGrid(columns: [GridItem(.adaptive(minimum: typeSize.isAccessibilitySize ? 300 : 150), spacing: 12, alignment: .top)], spacing: 12) {
                ForEach(feed.items) { bookmark in
                    let route = Route.bookmark(bookmark.id), isPicked = picked.contains(route)
                    Button {
                        if editMode?.wrappedValue.isEditing != true { openRoute(route) }
                        else if isPicked { picked.remove(route) }
                        else { picked.insert(route) }
                    } label: {
                        BookmarkCard(bookmark: bookmark, selected: isPicked || selection?.wrappedValue == route)
                            .overlay(alignment: .topTrailing) {
                                if editMode?.wrappedValue.isEditing == true {
                                    Image(systemName: isPicked ? "checkmark.circle.fill" : "circle")
                                        .font(.title2)
                                        .foregroundStyle(isPicked ? AnyShapeStyle(.white) : AnyShapeStyle(.secondary), .tint)
                                        .padding(8)
                                }
                            }
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(isPicked ? .isSelected : [])
                    .draggable(DraggedPost(id: bookmark.id, url: bookmark.url))
                    .contextMenu { menu(bookmark) }
                    .onAppear { if bookmark.id == feed.items.last?.id { more() } }
                }
            }
            .padding(.horizontal)
            if feed.loading, !feed.items.isEmpty, !feed.finished { ProgressView().padding() }
        }
    }
}

/// One post in the grid: its picture, or its words where it has none.
private struct BookmarkCard: View {
    let bookmark: Bookmark
    let selected: Bool
    @Environment(Account.self) private var account

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let reference = bookmark.thumbnailReference {
                Color.clear.aspectRatio(4 / 3, contentMode: .fit)
                    .overlay { RemoteImage(reference: reference, hidesBars: bookmark.plugin == "youtube") }
                    .overlay { if bookmark.thumbnail?.type == "video" { Image(systemName: "play.fill").font(.title2).foregroundStyle(.white).shadow(radius: 3) } }
                    .clipped()
            }
            VStack(alignment: .leading, spacing: 6) {
                Text(bookmark.headline).bookmarkioFont(.subheadline, weight: .semibold).lineLimit(bookmark.thumbnailReference == nil ? 5 : 2)
                if bookmark.thumbnailReference == nil, let excerpt = bookmark.excerpt {
                    Text(excerpt).bookmarkioFont(.footnote).foregroundStyle(.secondary).lineLimit(4)
                }
                HStack(spacing: 5) {
                    PlatformBadge(plugin: bookmark.plugin, name: account.platformName(bookmark.plugin), size: 14)
                    Text(bookmark.byline ?? (bookmark.plugin == "web" ? bookmark.host : account.platformName(bookmark.plugin))).lineLimit(1)
                }
                .bookmarkioFont(.caption)
                .foregroundStyle(.secondary)
            }
            .multilineTextAlignment(.leading)
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(.fill.quaternary)
        .clipShape(.rect(cornerRadius: 14, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(selected ? AnyShapeStyle(.tint) : AnyShapeStyle(.separator), lineWidth: selected ? 2 : 0.5) }
        .contentShape(.rect(cornerRadius: 14))
        .accessibilityElement(children: .combine)
    }
}
