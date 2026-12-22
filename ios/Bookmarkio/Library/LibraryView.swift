import SwiftUI

/// The library: everything saved, newest first, filtered the way the desktop's sidebar filters.
struct LibraryView: View {
    @State private var query: LibraryQuery
    @Binding var opened: Opened
    @State private var adding = false
    @State private var choosingAuthor = false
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
                    ToolbarItem(placement: .topBarLeading) { LibraryFilterMenu(query: $query, choosingAuthor: $choosingAuthor) }
                    ToolbarItem(placement: .primaryAction) {
                        Button("Add Bookmark", systemImage: "plus") { adding = true }
                    }
                }
        }
        .sheet(isPresented: $adding) { AddBookmarkSheet() }
        .sheet(isPresented: $choosingAuthor) { AuthorPicker(query: $query) }
        .onChange(of: account.tagChange) { _, change in
            if let change { query.follow(change) }
        }
    }
}
