import CoreSpotlight

/// Saved posts in iOS's own search. A result opens its post (MainTabs).
enum Spotlight {
    /// Puts posts in as they now are.
    static func index(_ posts: [Bookmark]) {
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

    static func remove(_ ids: [String]) { CSSearchableIndex.default().deleteSearchableItems(withIdentifiers: ids) }

    static func clear() { CSSearchableIndex.default().deleteAllSearchableItems() }
}
