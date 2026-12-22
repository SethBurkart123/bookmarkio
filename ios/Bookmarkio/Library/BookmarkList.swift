import SwiftUI

/// Posts as one of the library's lists shows them, and everything a list of posts can do: open, swipe, long-press, pick
/// many and change them together, as rows or as a grid. The library, a tag or platform, and search all use it.
struct BookmarkList<Header: View>: View {
    let query: LibraryQuery
    private let header: Header?
    @State private var feed = BookmarkFeed()
    @State private var picked: Set<Route> = []
    @State private var pickingAll: Task<Void, Never>?
    @State private var editMode = EditMode.inactive
    @State private var tagging: PostSelection?
    @State private var deleting: PostSelection?
    @AppStorage("libraryLayout") private var layout = LibraryLayout.list
    @Environment(Account.self) private var account
    @Environment(\.routeSelection) private var selection
    @Environment(\.openRoute) private var openRoute

    private var allPicked: Bool { !feed.items.isEmpty && picked.count == feed.items.count && feed.finished }

    /// `header` goes above the posts, in the same list: the pages a search found.
    init(query: LibraryQuery, header: Header?) {
        self.query = query
        self.header = header
    }

    private struct Reload: Hashable { let query: LibraryQuery; let library: Int }

    private var pickedPosts: [Bookmark] { feed.items.filter { picked.contains(.bookmark($0.id)) } }

    var body: some View {
        content
            .refreshable { await account.refresh() }
            .overlay { if feed.items.isEmpty, header == nil { empty } }
            .navigationTitle(editMode.isEditing && query.text.isEmpty ? pickedCount : query.title(platformName: account.platformName))
            .toolbar {
                if editMode.isEditing { ToolbarItemGroup(placement: .bottomBar) { bulkActions } }
                // The field takes the bar's place while searching, so the results' heading has these there.
                if query.text.isEmpty {
                    if editMode.isEditing { ToolbarItem(placement: .topBarLeading) { pickAllButton } }
                    ToolbarItem(placement: .primaryAction) { pickButton }
                }
            }
            .toolbar(editMode.isEditing ? .hidden : .automatic, for: .tabBar) // its place goes to the actions
            .environment(\.editMode, $editMode)
            .task(id: Reload(query: query, library: account.library.revision)) { await reload() }
            .onChange(of: query) { stopPicking() }
            .sheet(item: $tagging) { chosen in TagEditor(posts: chosen.posts) { stopPicking() } }
            .confirmationDialog(deleting?.posts.count == 1 ? "Delete this post?" : "Delete \(deleting?.posts.count ?? 0) posts?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { chosen in
                Button("Delete", role: .destructive) { delete(chosen.posts) }
            } message: { chosen in
                Text(chosen.posts.count == 1 ? "Its tags and notes go with it." : "Their tags and notes go with them.")
            }
    }

    @ViewBuilder private var content: some View {
        if layout == .grid, header == nil {
            BookmarkGrid(feed: feed, picked: $picked, menu: menu, more: more)
        } else {
            RouteList(picked: $picked) {
                header.selectionDisabled(editMode.isEditing) // only posts are picked
                Section {
                    ForEach(feed.items) { bookmark in
                        let moment = query.text.isEmpty ? nil : bookmark.moments?.first
                        NavigationLink(value: Route.bookmark(bookmark.id)) { BookmarkRow(bookmark: bookmark) }
                            .navigationLinkIndicatorVisibility(.hidden)
                            .listRowSeparator(moment == nil ? .automatic : .hidden, edges: .bottom)
                            .draggable(DraggedPost(id: bookmark.id, url: bookmark.url))
                            .swipeActions(edge: .leading, allowsFullSwipe: true) { ArchiveButton(posts: [bookmark]).tint(.indigo) }
                            .swipeActions(edge: .trailing) {
                                Button("Delete", systemImage: "trash", role: .destructive) { deleting = PostSelection(posts: [bookmark]) }
                                Button("Tags", systemImage: "tag") { tagging = PostSelection(posts: [bookmark]) }.tint(.orange)
                            }
                            .contextMenu { menu(bookmark) }
                            .onAppear { if bookmark.id == feed.items.last?.id { more() } }
                        // A row of its own: inside the post's row, its button would take every tap.
                        if let moment {
                            MomentButton(moment: moment, words: query.text) { openRoute(.bookmark(bookmark.id, seconds: Int(moment.start))) }
                                .padding(.top, -16) // up through the row's own margin, close to its post
                                .listRowSeparator(.hidden, edges: .top)
                                .disabled(editMode.isEditing)
                        }
                    }
                    if feed.loading, !feed.items.isEmpty, !feed.finished {
                        ProgressView().frame(maxWidth: .infinity).listRowSeparator(.hidden)
                    }
                } header: {
                    if !query.text.isEmpty, !feed.items.isEmpty {
                        HStack(spacing: 20) {
                            Text(editMode.isEditing ? pickedCount : "Posts")
                            Spacer()
                            if editMode.isEditing { pickAllButton }
                            pickButton.labelStyle(.titleOnly)
                        }
                        .frame(minHeight: 44)
                        .padding(.top, -20)
                        .padding(.bottom, -10)
                    }
                }
            }
            .listStyle(.plain)
            .rows()
        }
    }

    private var pickedCount: String { picked.isEmpty ? "Select Posts" : "\(picked.count) Selected" }

    private var pickAllButton: some View {
        Button(allPicked ? "Deselect All" : "Select All") { allPicked ? picked = [] : pickAll() }
    }

    @ViewBuilder private var pickButton: some View {
        if editMode.isEditing {
            Button("Done", action: stopPicking).keyboardShortcut(.cancelAction)
        } else if !feed.items.isEmpty {
            Button("Select", systemImage: "checkmark.circle") {
                UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) // the keyboard would cover the actions
                withAnimation { editMode = .active }
            }
        }
    }

    private func menu(_ bookmark: Bookmark) -> BookmarkMenu {
        BookmarkMenu(bookmark: bookmark, onTags: { tagging = PostSelection(posts: [bookmark]) }, onDelete: { deleting = PostSelection(posts: [bookmark]) })
    }

    @ViewBuilder private var bulkActions: some View {
        let posts = pickedPosts
        Group {
            // A mix offers both ways; posts all in one place offer the other.
            if posts.contains(where: { $0.archived == true }) { ArchiveButton(posts: posts, archived: false, then: stopPicking) }
            if posts.isEmpty || posts.contains(where: { $0.archived != true }) { ArchiveButton(posts: posts, archived: true, then: stopPicking) }
            Spacer()
            Button("Tags", systemImage: "tag") { tagging = PostSelection(posts: posts) }
            Spacer()
            Button("Delete", systemImage: "trash", role: .destructive) { deleting = PostSelection(posts: posts) }
        }
        .disabled(posts.isEmpty)
    }

    @ViewBuilder private var empty: some View {
        if feed.failed {
            ContentUnavailableView {
                Label("Couldn't Load Posts", systemImage: "wifi.exclamationmark")
            } actions: {
                Button("Try Again") { Task { await reload() } }.buttonStyle(.borderedProminent)
            }
        } else if !feed.loadedOnce || feed.loading {
            ProgressView()
        } else if !query.text.isEmpty {
            ContentUnavailableView.search(text: query.text)
        } else if query.isFiltered {
            ContentUnavailableView("Nothing Here", systemImage: "line.3.horizontal.decrease.circle", description: Text("No saved posts match these filters."))
        } else {
            ContentUnavailableView("Nothing Saved Yet", systemImage: "bookmark", description: Text("Save a link with the + button, or share one to Bookmarkio from any app."))
        }
    }

    private func reload() async {
        do { try await feed.reload(query, account: account) } catch { account.report(error) }
    }

    private func more() {
        Task { do { try await feed.more(query, account: account) } catch { account.report(error) } }
    }

    /// A search comes from the server a page at a time, so the rest of it loads first.
    private func pickAll() {
        pickingAll?.cancel()
        pickingAll = Task {
            do {
                while !feed.finished, !Task.isCancelled {
                    // Scrolling may have asked for the next page already.
                    if feed.loading { try await Task.sleep(for: .milliseconds(50)) } else { try await feed.more(query, account: account) }
                }
            } catch { account.report(error) }
            if !Task.isCancelled { picked = Set(feed.items.map { .bookmark($0.id) }) }
        }
    }

    private func delete(_ posts: [Bookmark]) {
        if case let .bookmark(open, _)? = selection?.wrappedValue, posts.contains(where: { $0.id == open }) { selection?.wrappedValue = nil }
        account.library.edit(BookmarkEdit(ids: Set(posts.map(\.id)), delete: true))
        stopPicking()
    }

    private func stopPicking() {
        pickingAll?.cancel()
        picked = []
        withAnimation { editMode = .inactive }
    }
}

extension BookmarkList where Header == EmptyView {
    init(query: LibraryQuery) { self.init(query: query, header: nil) }
}

/// The posts a sheet or question is about.
private struct PostSelection: Identifiable {
    let posts: [Bookmark]
    var id: [String] { posts.map(\.id) }
}

/// How this device shows the library.
enum LibraryLayout: String { case list, grid }

/// Archives posts, or takes them back out: the other of where they are, unless `archived` says which.
struct ArchiveButton: View {
    let posts: [Bookmark]
    var archived: Bool?
    var then: () -> Void = {}
    @Environment(Account.self) private var account

    var body: some View {
        let archive = archived ?? (posts.first?.archived != true)
        Button(archive ? "Archive" : "Move to Inbox", systemImage: archive ? "archivebox" : "tray.and.arrow.up") {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            withAnimation { account.library.edit(BookmarkEdit(ids: Set(posts.map(\.id)), archived: archive)) }
            then()
        }
    }
}

/// What a post's long press and its screen's More menu offer.
struct BookmarkMenu: View {
    let bookmark: Bookmark
    let onTags: () -> Void
    let onDelete: () -> Void
    @Environment(\.openRoute) private var openRoute

    var body: some View {
        if let url = bookmark.webURL {
            Button("Open Original", systemImage: "safari") { UIApplication.shared.open(url) }
            ShareLink(item: url) { Label("Share", systemImage: "square.and.arrow.up") }
            Button("Copy Link", systemImage: "link") { UIPasteboard.general.url = url }
        }
        NewWindowButton(route: .bookmark(bookmark.id))
        if let author = bookmark.byline {
            Button("More from \(author)", systemImage: "person") { openRoute(.library(LibraryQuery(plugin: bookmark.plugin, author: author))) }
        }
        Divider()
        ArchiveButton(posts: [bookmark])
        Button("Tags", systemImage: "tag", action: onTags)
        Divider()
        Button("Delete", systemImage: "trash", role: .destructive, action: onDelete)
    }
}

/// A post picked up from a list: its link for other apps, its id for a page it is dropped on.
struct DraggedPost: Codable, Transferable {
    let id: String
    let url: String

    static var transferRepresentation: some TransferRepresentation {
        ProxyRepresentation(exporting: \.url)
        CodableRepresentation(contentType: .json)
    }
}
