import SwiftUI

/// One search over everything: saved posts (by meaning and words, as the server ranks them) and pages.
struct SearchView: View {
    @Binding var opened: Opened
    @State private var text = ""
    /// The text once typing pauses, trimmed: what the lists show.
    @State private var searched = ""
    @State private var pages: [PageSummary] = []
    @State private var showingAllPages = false
    @Environment(Account.self) private var account

    private struct Reload: Hashable { let text: String; let pages: Int }

    var body: some View {
        ListDetail(opened: $opened) {
            Group {
                if searched.isEmpty { suggestions } else { BookmarkList(query: LibraryQuery(text: searched), header: pages.isEmpty ? nil : foundPages) }
            }
            .navigationTitle("Search")
            // In the bar and always shown: left to itself, iOS 27 shows no field on this tab.
            .searchable(text: $text, placement: .navigationBarDrawer(displayMode: .always), prompt: "Posts, pages, transcripts")
        }
        .searchPresentationToolbarBehavior(.avoidHidingContent) // the results' Select button stays
        .task(id: text) {
            let next = text.trimmingCharacters(in: .whitespaces)
            if !next.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
            if !Task.isCancelled { searched = next }
        }
        .task(id: Reload(text: searched, pages: account.pages.revision)) {
            guard !searched.isEmpty else { pages = []; return }
            do { pages = try await account.client.pages(matching: searched) } catch {
                guard !error.isCancelled else { return }
                pages = account.pages.pages.filter { $0.title.localizedStandardContains(searched) } // offline, by title
                account.report(error, quiet: true)
            }
        }
        .onChange(of: searched) { showingAllPages = false }
    }

    private var foundPages: some View {
        Section("Pages") {
            ForEach(showingAllPages ? pages : Array(pages.prefix(5))) { page in
                NavigationLink(value: Route(page)) { PageRow(page: page, children: account.pages.count(in: page.id)) }
            }
            if pages.count > 5, !showingAllPages {
                Button("Show All \(pages.count) Pages") { withAnimation { showingAllPages = true } }.bookmarkioFont(.subheadline)
            }
        }
    }

    /// Before typing: the tags and platforms to jump to.
    private var suggestions: some View {
        RouteList {
            if let tags = account.facets?.tags, !tags.isEmpty {
                Section("Tags") {
                    ForEach(tags.prefix(12)) { tag in
                        NavigationLink(value: Route.library(LibraryQuery(tag: tag.name))) {
                            LabeledContent { Text("\(tag.count)").monospacedDigit() } label: { Label { Text(tag.name) } icon: { tag.mark }.labelStyle(RowLabelStyle()) }
                        }
                    }
                }
            }
            if let platforms = account.facets?.plugins, !platforms.isEmpty {
                Section("Platforms") {
                    ForEach(platforms) { p in
                        NavigationLink(value: Route.library(LibraryQuery(plugin: p.id))) {
                            LabeledContent { Text("\(p.count)").monospacedDigit() } label: {
                                Label { Text(p.name) } icon: { PlatformBadge(plugin: p.id, name: p.name, size: 24) }.labelStyle(RowLabelStyle())
                            }
                        }
                    }
                }
            }
        }
        .rows()
    }
}
