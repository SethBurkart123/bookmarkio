import SwiftUI

/// One search over everything: saved posts (by meaning and words, as the server ranks them) and pages.
struct SearchView: View {
    @State private var text = ""
    @State private var feed = BookmarkFeed()
    @State private var pages: [PageSummary] = []
    @State private var path = NavigationPath()
    @State private var tagging: Bookmark?
    @State private var deleting: Bookmark?
    @Environment(AppModel.self) private var model
    @Environment(\.client) private var client

    private struct Reload: Hashable { var text: String; var library: Int; var pages: Int }

    private var query: LibraryQuery {
        var q = LibraryQuery()
        q.text = text
        return q
    }

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if text.trimmingCharacters(in: .whitespaces).isEmpty {
                    suggestions
                } else {
                    results
                }
            }
            .navigationTitle("Search")
            .withRoutes()
        }
        .environment(\.openRoute, OpenRouteAction { path.append($0) })
        .searchable(text: $text, placement: .automatic, prompt: "Posts, pages, transcripts")
        // An edit or delete made in a result's own screen bumps a version, so coming back shows the change.
        .task(id: Reload(text: text, library: model.libraryVersion, pages: model.pagesVersion)) {
            let q = text.trimmingCharacters(in: .whitespaces)
            guard !q.isEmpty, let client else { pages = []; return }
            try? await Task.sleep(for: .milliseconds(250)) // typing pauses before a search goes out
            guard !Task.isCancelled else { return }
            let feed = feed, query = query
            async let found: [PageSummary] = client.get("/api/pages", query: [.init(name: "q", value: q)])
            do {
                try await feed.reload(query, client: client)
                pages = try await found
            } catch { if !Task.isCancelled { model.report(error) } }
        }
        .sheet(item: $tagging) { TagEditor(bookmark: $0) { updated in
                feed.update(updated.id) { $0.tags = updated.tags }
                model.libraryVersion += 1 // a list filtered by tag reloads, so a post that lost the tag leaves it
            } }
        .confirmationDialog("Delete this post?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { bookmark in
            Button("Delete", role: .destructive) {
                feed.remove(bookmark.id)
                Task {
                        guard let client else { return }
                        // A delete the server didn't take puts the post back: the list reloads as it stands.
                        do { try await BookmarkActions.delete(bookmark, client: client) } catch { model.report(error); model.libraryVersion += 1 }
                    }
            }
        }
    }

    private var results: some View {
        List {
            if !pages.isEmpty {
                Section("Pages") {
                    ForEach(pages.prefix(5)) { page in
                        NavigationLink(value: page.isFolder ? Route.folder(page) : Route.page(id: page.id, title: page.title)) {
                            PageRow(page: page, children: 0)
                        }
                    }
                }
            }
            Section {
                ForEach(feed.items) { bookmark in
                    NavigationLink(value: Route.bookmark(bookmark)) { BookmarkRow(bookmark: bookmark) }
                        .contextMenu {
                            BookmarkMenu(bookmark: bookmark, onArchive: { toggleArchive(bookmark) }, onTags: { tagging = bookmark }, onDelete: { deleting = bookmark })
                        }
                        .onAppear {
                            if bookmark.id == feed.items.last?.id, let client { Task { try? await feed.more(query, client: client) } }
                        }
                }
            } header: {
                if !pages.isEmpty { Text("Posts") }
            }
        }
        .listStyle(.plain)
        .overlay {
            if feed.loadedOnce, feed.items.isEmpty, pages.isEmpty, !feed.loading {
                ContentUnavailableView.search(text: text)
            }
        }
    }

    private func toggleArchive(_ bookmark: Bookmark) {
        guard let client else { return }
        let archived = !(bookmark.archived ?? false)
        feed.update(bookmark.id) { $0.archived = archived }
        Task {
            do {
                try await BookmarkActions.setArchived(archived, bookmark, client: client)
                model.libraryVersion += 1
            } catch {
                feed.update(bookmark.id) { $0.archived = !archived }
                model.report(error)
            }
        }
    }

    /// Before typing: the tags and platforms to jump to.
    private var suggestions: some View {
        List {
            if let tags = model.facets?.tags, !tags.isEmpty {
                Section("Tags") {
                    ForEach(tags.prefix(12)) { tag in
                        NavigationLink(value: Route.tag(tag.name)) {
                            HStack {
                                Label(tag.name, systemImage: "tag")
                                Spacer()
                                Text("\(tag.count)").foregroundStyle(.secondary).monospacedDigit()
                            }
                        }
                    }
                }
            }
            if let platforms = model.facets?.plugins, !platforms.isEmpty {
                Section("Platforms") {
                    ForEach(platforms) { p in
                        NavigationLink(value: Route.platform(p.id)) {
                            HStack(spacing: 12) {
                                PlatformBadge(plugin: p.id, name: p.name, size: 24)
                                Text(p.name)
                                Spacer()
                                Text("\(p.count)").foregroundStyle(.secondary).monospacedDigit()
                            }
                        }
                    }
                }
            }
        }
        .bookmarkioFont(.body)
    }
}
