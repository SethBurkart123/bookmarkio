import SwiftUI

/// The library: everything saved, newest first, filtered the way the desktop's sidebar filters.
struct LibraryView: View {
    @State private var query: LibraryQuery
    @Binding var opened: Opened
    @State private var adding = false
    @AppStorage("libraryLayout") private var layout = LibraryLayout.list
    @Environment(Account.self) private var account

    init(query: LibraryQuery, opened: Binding<Opened>) {
        _query = State(initialValue: query)
        _opened = opened
    }

    var body: some View {
        ListDetail(opened: $opened) {
            BookmarkList(query: query)
                .toolbarTitleDisplayMode(.large)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) { filterMenu }
                    ToolbarItem(placement: .primaryAction) {
                        Button("Add Bookmark", systemImage: "plus") { adding = true }
                    }
                }
        }
        .sheet(isPresented: $adding) { AddBookmarkSheet() }
    }

    /// The sidebar's choices as one native menu: where to look, what to show first.
    private var filterMenu: some View {
        Menu {
            Picker("Show", selection: $query.status) {
                Label("Everything", systemImage: "books.vertical").tag(LibraryQuery.Status.all)
                Label("Inbox", systemImage: "tray").tag(LibraryQuery.Status.inbox)
                Label("Archive", systemImage: "archivebox").tag(LibraryQuery.Status.archive)
            }
            if let platforms = account.facets?.plugins, !platforms.isEmpty {
                Picker(selection: $query.plugin) {
                    Text("All Platforms").tag(String?.none)
                    ForEach(platforms) { p in
                        Text("\(p.name)  \(p.count)").tag(Optional(p.id))
                    }
                } label: {
                    Label(query.plugin.map { account.platformName($0) } ?? "Platform", systemImage: "square.grid.2x2")
                }
                .pickerStyle(.menu)
            }
            if let tags = account.facets?.tags, !tags.isEmpty {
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
            Picker("Layout", selection: $layout) {
                Label("List", systemImage: "list.bullet").tag(LibraryLayout.list)
                Label("Grid", systemImage: "square.grid.2x2").tag(LibraryLayout.grid)
            }
            if query.isFiltered {
                Divider()
                Button("Clear Filters", systemImage: "xmark.circle") { query = LibraryQuery(sort: query.sort) }
            }
        } label: {
            Label("Filter", systemImage: query.isFiltered ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
        }
    }
}
