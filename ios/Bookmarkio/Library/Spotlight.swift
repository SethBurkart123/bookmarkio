import CoreSpotlight

/// Saved posts in iOS's own search. A result opens its post (MainTabs).
enum Spotlight {
    /// One change after another, so signing out clears what was still being put in.
    private static let queue = DispatchQueue(label: "spotlight", qos: .utility)

    /// Puts posts in as they now are.
    static func index(_ posts: [Bookmark]) {
        queue.async {
            CSSearchableIndex.default().indexSearchableItems(posts.map { post in
                let shown = CSSearchableItemAttributeSet(contentType: .url)
                shown.title = post.headline
                shown.contentDescription = post.excerpt
                shown.authorNames = post.author.map { [$0] }
                shown.keywords = post.tags + [post.plugin]
                shown.contentURL = post.webURL
                return CSSearchableItem(uniqueIdentifier: post.id, domainIdentifier: nil, attributeSet: shown)
            })
        }
    }

    static func remove(_ ids: [String]) { queue.async { CSSearchableIndex.default().deleteSearchableItems(withIdentifiers: ids) } }

    static func clear() { queue.async { CSSearchableIndex.default().deleteAllSearchableItems() } }
}
