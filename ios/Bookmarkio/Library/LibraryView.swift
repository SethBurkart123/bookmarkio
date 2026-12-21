import SwiftUI

/// Pages a post or page can push onto any navigation stack in the app.
enum Route: Hashable {
    case bookmark(Bookmark)
    case bookmarkID(String, seconds: Int? = nil)
    case page(id: String, title: String)
    case folder(PageSummary)
    case tag(String)
    case platform(String)
}

/// The library: everything saved, newest first, filtered the way the desktop's sidebar filters.
struct LibraryView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.client) private var client
    @State private var query: LibraryQuery
    @State private var feed = BookmarkFeed()
    @Binding var opened: Opened
    @State private var adding = false
    @State private var tagging: Bookmark?
    @State private var deleting: Bookmark?

    init(query: LibraryQuery, opened: Binding<Opened>) {
        _query = State(initialValue: query)
        _opened = opened
    }

    var body: some View {
        ListDetail(opened: $opened) {
            BookmarkList(feed: feed, query: query, tagging: $tagging, deleting: $deleting)
                .navigationTitle(query.title(platformName: { model.platformName($0) }))
                .toolbarTitleDisplayMode(.large)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) { filterMenu }
                    ToolbarItem(placement: .primaryAction) {
                        Button("Add Bookmark", systemImage: "plus") { adding = true }
                    }
                }
        }
        .task(id: Reload(query: query, version: model.libraryVersion, library: model.library?.revision)) { await reload() }
        .sheet(isPresented: $adding) { AddBookmarkSheet() }
        .sheet(item: $tagging) { bookmark in
            TagEditor(bookmark: bookmark) { updated in
                feed.update(updated.id) { $0.tags = updated.tags }
                model.libraryVersion += 1 // a list filtered by tag reloads, so a post that lost the tag leaves it
            }
        }
        .confirmationDialog("Delete this post?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { bookmark in
            Button("Delete", role: .destructive) { delete(bookmark) }
        } message: { _ in
            Text("Its tags and notes go with it.")
        }
    }

    private struct Reload: Equatable { let query: LibraryQuery; let version: Int; let library: Int? }

    private func reload() async {
        guard let client else { return }
        do { try await feed.reload(query, client: client, library: model.library) } catch { model.report(error) }
    }

    private func delete(_ bookmark: Bookmark) {
        guard let client else { return }
        feed.remove(bookmark.id)
        if case let .bookmark(open)? = opened.selection, open.id == bookmark.id { opened = Opened() }
        Task {
            // Every list reloads either way: Search and tag lists drop the post, or it comes back after a failed delete.
            do { try await BookmarkActions.delete(bookmark, client: client, library: model.library) } catch { model.report(error) }
            model.libraryVersion += 1
            await model.loadFacets()
        }
    }

    /// The sidebar's choices as one native menu: where to look, what to show first.
    private var filterMenu: some View {
        Menu {
            Picker("Show", selection: $query.status) {
                Label("Everything", systemImage: "books.vertical").tag(LibraryQuery.Status.all)
                Label("Inbox", systemImage: "tray").tag(LibraryQuery.Status.inbox)
                Label("Archive", systemImage: "archivebox").tag(LibraryQuery.Status.archive)
            }
            if let platforms = model.facets?.plugins, !platforms.isEmpty {
                Picker(selection: $query.plugin) {
                    Text("All Platforms").tag(String?.none)
                    ForEach(platforms) { p in
                        Text("\(p.name)  \(p.count)").tag(Optional(p.id))
                    }
                } label: {
                    Label(query.plugin.map { model.platformName($0) } ?? "Platform", systemImage: "square.grid.2x2")
                }
                .pickerStyle(.menu)
            }
            if let tags = model.facets?.tags, !tags.isEmpty {
                Picker(selection: $query.tag) {
                    Text("Any Tag").tag(String?.none)
                    ForEach(tags) { t in
                        Text("\(t.name)  \(t.count)").tag(Optional(t.name))
                    }
                } label: {
                    Label(query.tag ?? "Tag", systemImage: "tag")
                }
                .pickerStyle(.menu)
            }
            Picker(selection: $query.sort) {
                Text("Date Saved").tag(LibraryQuery.Sort.saved)
                Text("Date Posted").tag(LibraryQuery.Sort.posted)
                Text("Title").tag(LibraryQuery.Sort.title)
                Text("Author").tag(LibraryQuery.Sort.author)
            } label: {
                Label("Sort By", systemImage: "arrow.up.arrow.down")
            }
            .pickerStyle(.menu)
            if query.isFiltered {
                Divider()
                Button("Clear Filters", systemImage: "xmark.circle") {
                    query.status = .all
                    query.plugin = nil
                    query.tag = nil
                }
            }
        } label: {
            Label("Filter", systemImage: query.isFiltered ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
        }
    }
}

/// A list of posts with the row actions every list shares; used by the library and by search.
struct BookmarkList: View {
    let feed: BookmarkFeed
    let query: LibraryQuery
    @Binding var tagging: Bookmark?
    @Binding var deleting: Bookmark?
    @Environment(AppModel.self) private var model
    @Environment(\.client) private var client

    var body: some View {
        RouteList {
            ForEach(feed.items) { bookmark in
                NavigationLink(value: Route.bookmark(bookmark)) {
                    BookmarkRow(bookmark: bookmark)
                }
                .draggable(DraggedPost(id: bookmark.id, url: bookmark.url))
                .swipeActions(edge: .leading, allowsFullSwipe: true) {
                    Button(bookmark.archived == true ? "Inbox" : "Archive", systemImage: bookmark.archived == true ? "tray.and.arrow.up" : "archivebox") { toggleArchive(bookmark) }
                        .tint(.indigo)
                }
                .swipeActions(edge: .trailing) {
                    Button("Delete", systemImage: "trash", role: .destructive) { deleting = bookmark }
                    Button("Tags", systemImage: "tag") { tagging = bookmark }.tint(.orange)
                }
                .contextMenu {
                    BookmarkMenu(bookmark: bookmark, onArchive: { toggleArchive(bookmark) }, onTags: { tagging = bookmark }, onDelete: { deleting = bookmark })
                }
                .onAppear {
                    if bookmark.id == feed.items.last?.id { Task { await more() } }
                }
            }
            if feed.loading && !feed.items.isEmpty {
                HStack { Spacer(); ProgressView(); Spacer() }.listRowSeparator(.hidden)
            }
        }
        .listStyle(.plain)
        .refreshable {
            guard let client else { return }
            do { try await feed.reload(query, client: client, library: model.library) } catch { model.report(error) }
            await model.loadFacets()
        }
        .overlay {
            if feed.items.isEmpty {
                if !feed.loadedOnce {
                    ProgressView()
                } else if !query.text.isEmpty {
                    ContentUnavailableView.search(text: query.text)
                } else if query.isFiltered {
                    ContentUnavailableView("Nothing Here", systemImage: "line.3.horizontal.decrease.circle", description: Text("No saved posts match these filters."))
                } else {
                    ContentUnavailableView("Nothing Saved Yet", systemImage: "bookmark", description: Text("Save a link with the + button, or share one to Bookmarkio from any app."))
                }
            }
        }
    }

    private func more() async {
        guard let client else { return }
        do { try await feed.more(query, client: client) } catch { model.report(error) }
    }

    private func toggleArchive(_ bookmark: Bookmark) {
        guard let client else { return }
        let archived = !(bookmark.archived ?? false)
        // An Inbox list loses what is archived from it, and the other way round; any other list keeps it, marked.
        if (query.status == .inbox && archived) || (query.status == .archive && !archived) {
            withAnimation { feed.remove(bookmark.id) }
        } else {
            feed.update(bookmark.id) { $0.archived = archived }
        }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        Task {
            // Every list reloads either way: other lists (Search, a second window) pick up the change, and after a failed
            // write this one shows the post where the server still has it.
            do { try await BookmarkActions.setArchived(archived, bookmark, client: client, library: model.library) } catch { model.report(error) }
            model.libraryVersion += 1
        }
    }
}

extension Route {
    /// A folder opens as its list, a page in the editor.
    init(_ page: PageSummary) {
        self = page.isFolder ? .folder(page) : .page(id: page.id, title: page.title)
    }

    /// The screen a route opens.
    @MainActor @ViewBuilder var screen: some View {
        switch self {
        case let .bookmark(bookmark): BookmarkDetailView(bookmark: bookmark)
        case let .bookmarkID(id, seconds): BookmarkDetailView(id: id, seconds: seconds)
        case let .page(id, title): PageEditorView(id: id, title: title)
        case let .folder(folder): PagesList(folder: folder)
        case let .tag(name): FilteredLibrary(query: LibraryQuery(tag: name))
        case let .platform(id): FilteredLibrary(query: LibraryQuery(plugin: id))
        }
    }

    /// A post or page that a window of its own opens: "post/<id>" or "page/<id>", the address WebSurface shows.
    init?(window: String) {
        let parts = window.split(separator: "/", maxSplits: 1).map(String.init)
        guard parts.count == 2 else { return nil }
        switch parts[0] {
        case "post": self = .bookmarkID(parts[1])
        case "page": self = .page(id: parts[1], title: "")
        default: return nil
        }
    }
}

extension View {
    /// Where a tap on a post, a page or a folder goes, wherever it is in the app.
    func withRoutes() -> some View {
        navigationDestination(for: Route.self) { $0.screen }
    }
}

/// What a list has open: the row picked in it, and what was opened from there.
struct Opened: Hashable {
    var selection: Route?
    var path: [Route] = []

    /// Both as one stack, for a narrow screen.
    var stack: [Route] {
        get { (selection.map { [$0] } ?? []) + path }
        set { self = Opened(selection: newValue.first, path: Array(newValue.dropFirst())) }
    }
}

extension EnvironmentValues {
    /// On a wide screen, the row a list has open beside it: lists select their rows with it.
    @Entry var routeSelection: Binding<Route?>? = nil
    /// On a wide screen, closes what is open beside the list (a deleted post or page); a pushed screen dismisses instead.
    @Entry var closeDetail: CloseAction? = nil
}

struct CloseAction {
    let close: () -> Void
    func callAsFunction() { close() }
}

/// A List whose rows, on a wide screen, open beside it as its selection.
struct RouteList<Content: View>: View {
    @ViewBuilder let content: Content
    @Environment(\.routeSelection) private var selection

    var body: some View {
        List(selection: selection) { content }
    }
}

/// A list and what it opens: side by side on a wide screen, pushed over the list on a narrow one.
struct ListDetail<Content: View>: View {
    @Binding var opened: Opened
    @ViewBuilder let list: Content
    @Environment(\.horizontalSizeClass) private var width

    var body: some View {
        if width == .compact {
            NavigationStack(path: $opened.stack) { list.withRoutes() }
                .environment(\.openRoute, OpenRouteAction { opened.stack.append($0) })
        } else {
            NavigationSplitView {
                list
                    .toolbar(removing: .sidebarToggle) // the tabs' sidebar has the one button
                    .environment(\.routeSelection, Binding { opened.selection } set: { opened = Opened(selection: $0) })
                    .environment(\.openRoute, OpenRouteAction { opened = Opened(selection: $0) })
            } detail: {
                NavigationStack(path: $opened.path) {
                    Group {
                        if let selection = opened.selection {
                            selection.screen.id(selection) // another row is another screen, not this one updated
                        } else {
                            ContentUnavailableView("Nothing Open", systemImage: "sidebar.left")
                        }
                    }
                    .withRoutes()
                }
                .environment(\.openRoute, OpenRouteAction { opened.path.append($0) })
                .environment(\.closeDetail, CloseAction { opened = Opened() })
            }
        }
    }
}

/// The posts with one tag or from one platform, pushed from search.
struct FilteredLibrary: View {
    let query: LibraryQuery
    @State private var feed = BookmarkFeed()
    @State private var tagging: Bookmark?
    @State private var deleting: Bookmark?
    @Environment(AppModel.self) private var model
    @Environment(\.client) private var client

    var body: some View {
        BookmarkList(feed: feed, query: query, tagging: $tagging, deleting: $deleting)
            .navigationTitle(query.title(platformName: { model.platformName($0) }))
            .task(id: [model.libraryVersion, model.library?.revision ?? 0]) {
                guard let client else { return }
                do { try await feed.reload(query, client: client, library: model.library) } catch { model.report(error) }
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
                        // Every list reloads either way: the other lists drop the post, or it comes back after a failed delete.
                        do { try await BookmarkActions.delete(bookmark, client: client, library: model.library) } catch { model.report(error) }
                        model.libraryVersion += 1
                    }
                }
            }
    }
}
