import SwiftUI

/// The sidebar's choices as one native menu: where to look, what to show first.
struct LibraryFilterMenu: View {
    @Binding var query: LibraryQuery
    @Binding var choosingAuthor: Bool
    @AppStorage("libraryLayout") private var layout = LibraryLayout.list
    @Environment(Account.self) private var account
    @Environment(\.openRoute) private var openRoute

    var body: some View {
        Menu {
            Picker("Show", selection: $query.status) {
                Label("Everything", systemImage: "books.vertical").tag(LibraryQuery.Status.all)
                Label("Inbox", systemImage: "tray").tag(LibraryQuery.Status.inbox)
                Label("Archive", systemImage: "archivebox").tag(LibraryQuery.Status.archive)
            }
            if let platforms = account.facets?.plugins, !platforms.isEmpty { platformMenu(platforms) }
            Button { choosingAuthor = true } label: {
                Label(query.author ?? "Author…", systemImage: "person")
            }
            if let tags = account.facets?.tags, !tags.isEmpty {
                Picker(selection: $query.tag) {
                    Text("Any Tag").tag(String?.none)
                    ForEach(tags) { t in
                        Label { Text("\(t.name)  \(t.count)") } icon: { t.mark }.tag(Optional(t.name))
                    }
                } label: {
                    Label(query.tag ?? "Tag", systemImage: "tag")
                }
                .pickerStyle(.menu)
            }
            Menu {
                ForEach(LibraryQuery.Sort.allCases, id: \.self) { sort in
                    Toggle(isOn: Binding(get: { query.sort == sort }, set: { _ in query.choose(sort) })) {
                        Text(sort.label)
                        if query.sort == sort { Text(direction) }
                    }
                }
            } label: {
                Label("Sort By", systemImage: "arrow.up.arrow.down")
                Text("\(query.sort.label), \(direction)")
            }
            Picker("Layout", selection: $layout) {
                Label("List", systemImage: "list.bullet").tag(LibraryLayout.list)
                Label("Grid", systemImage: "square.grid.2x2").tag(LibraryLayout.grid)
            }
            .pickerStyle(.palette) // side by side, so the menu fits a phone
            Divider()
            Button("Manage Tags", systemImage: "tag.square") { openRoute(.tags) }
            if query.isFiltered {
                Button("Clear Filters", systemImage: "xmark.circle") { query = query.unfiltered }
            }
        } label: {
            Label("Filter", systemImage: query.isFiltered ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
        }
    }

    private var direction: String {
        if query.sort.isText { return query.ascending ? "A to Z" : "Z to A" }
        return query.ascending ? "Oldest First" : "Newest First"
    }

    /// Every platform, each with its collections under it.
    private func platformMenu(_ platforms: [Facets.Platform]) -> some View {
        Menu {
            choice("All Platforms", plugin: nil)
            ForEach(platforms) { p in
                if p.ownCollections.isEmpty {
                    choice("\(p.name)  \(p.count)", plugin: p.id)
                } else {
                    Menu("\(p.name)  \(p.count)") {
                        choice("All of \(p.name)", plugin: p.id)
                        ForEach(p.ownCollections, id: \.name) { c in choice("\(c.name)  \(c.count)", plugin: p.id, collection: c.name) }
                    }
                }
            }
        } label: {
            Label(query.collection ?? query.plugin.map { account.platformName($0) } ?? "Platform", systemImage: "square.grid.2x2")
        }
    }

    private func choice(_ name: String, plugin: String?, collection: String? = nil) -> some View {
        Toggle(name, isOn: Binding(get: { query.plugin == plugin && query.collection == collection }, set: { _ in
            query.plugin = plugin
            query.collection = collection
        }))
    }
}
