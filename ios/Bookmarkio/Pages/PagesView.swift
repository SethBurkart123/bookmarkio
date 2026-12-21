import SwiftUI

/// One level of the desktop's notes tree: a folder opens as its own list, a page in the editor.
struct PagesList: View {
    let folder: PageSummary?
    @Environment(PagesStore.self) private var store
    @Environment(AppModel.self) private var model
    @Environment(\.client) private var client
    @Environment(\.openRoute) private var openRoute
    @State private var renaming: PageSummary?
    @State private var newTitle = ""
    @State private var naming: Naming?
    @State private var deleting: PageSummary?
    @State private var moving: PageSummary?

    enum Naming: Identifiable { case folder; var id: Int { 0 } }

    var body: some View {
        let items = store.children(of: folder?.id)
        RouteList {
            if folder == nil, !store.shared.isEmpty {
                Section("Shared with You") {
                    ForEach(store.shared) { shared in
                        NavigationLink(value: Route.page(id: shared.address.route, title: shared.page.title)) {
                            HStack(spacing: 12) {
                                PersonAvatar(name: shared.ownerEmail, color: "", size: 28)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(shared.page.displayTitle).bookmarkioFont(.body, weight: .medium).lineLimit(2)
                                    Text("\(shared.ownerEmail) · \(shared.role.label)")
                                        .bookmarkioFont(.footnote).foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                }
            }
            Section {
                ForEach(items) { page in
                    NavigationLink(value: Route(page)) {
                        PageRow(page: page, children: page.isFolder ? store.count(in: page.id) : 0)
                    }
                    .draggable(page.id)
                    .modifier(DropOnPage(page: page))
                    .swipeActions(edge: .trailing) {
                        Button("Delete", systemImage: "trash", role: .destructive) { deleting = page }
                        Button("Move", systemImage: "folder") { moving = page }.tint(.indigo)
                    }
                    .contextMenu {
                        if !page.isFolder { NewWindowButton(route: "page/\(page.id)") }
                        Button("Rename", systemImage: "pencil") { newTitle = page.title; renaming = page }
                        Button("Move", systemImage: "folder") { moving = page }
                        Divider()
                        Button("Delete", systemImage: "trash", role: .destructive) { deleting = page }
                    }
                }
            } header: {
                if folder == nil, !store.shared.isEmpty { Text("Your Pages") }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(folder?.displayTitle ?? "Pages")
        .toolbarTitleDisplayMode(folder == nil ? .large : .inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                // A tap makes a page; a long press offers a folder too.
                Menu {
                    Button("New Page", systemImage: "doc.badge.plus") { newPage() }
                    Button("New Folder", systemImage: "folder.badge.plus") { newTitle = ""; naming = .folder }
                } label: {
                    Label("New", systemImage: "square.and.pencil")
                } primaryAction: {
                    newPage()
                }
            }
        }
        .refreshable {
            guard let client else { return }
            do { try await store.reload(client: client) } catch { model.report(error) }
        }
        // A folder opened from search before the Pages tab has shown loads the tree itself.
        .task {
            guard !store.loaded, let client else { return }
            do { try await store.reload(client: client) } catch { model.report(error) }
        }
        .overlay {
            // At the top, pages others share count too: their section shows even with none of your own.
            if items.isEmpty && (folder != nil || store.shared.isEmpty) {
                if !store.loaded {
                    ProgressView()
                } else {
                    ContentUnavailableView {
                        Label(folder == nil ? "No Pages Yet" : "Empty Folder", systemImage: "doc.text")
                    } description: {
                        Text("Pages are notes that can link to what you've saved.")
                    } actions: {
                        Button("New Page", action: newPage).buttonStyle(.borderedProminent)
                    }
                }
            }
        }
        .alert("Rename", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Title", text: $newTitle)
            Button("Cancel", role: .cancel) {}
            Button("Rename") { if let page = renaming { rename(page) } }
        }
        .alert("New Folder", isPresented: Binding(get: { naming != nil }, set: { if !$0 { naming = nil } })) {
            TextField("Name", text: $newTitle)
            Button("Cancel", role: .cancel) {}
            Button("Create") { newFolder() }
        }
        .confirmationDialog(deleting?.isFolder == true ? "Delete this folder and everything in it?" : "Delete this page?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { page in
            Button("Delete", role: .destructive) { delete(page) }
        }
        .sheet(item: $moving) { page in
            MoveSheet(page: page) { target in move(page, to: target) }
        }
    }

    private func newPage() {
        guard let client else { return }
        Task {
            do {
                let page = try await store.create(in: folder?.id, client: client)
                openRoute(.page(id: page.id, title: ""))
            } catch { model.report(error) }
        }
    }

    private func newFolder() {
        guard let client else { return }
        let title = newTitle.trimmingCharacters(in: .whitespaces)
        Task {
            do { try await store.create(in: folder?.id, kind: "folder", title: title, client: client) } catch { model.report(error) }
        }
    }

    private func rename(_ page: PageSummary) {
        guard let client else { return }
        let title = newTitle.trimmingCharacters(in: .whitespaces)
        Task { do { try await store.rename(page, to: title, client: client); model.pagesVersion += 1 } catch { model.report(error) } }
    }

    private func delete(_ page: PageSummary) {
        guard let client else { return }
        // Search keeps its own page results, and reloads them when the pages version moves.
        Task { do { try await store.delete(page, client: client); model.pagesVersion += 1 } catch { model.report(error) } }
    }

    private func move(_ page: PageSummary, to target: String?) {
        guard let client else { return }
        Task { do { try await store.move(page, to: target, client: client); model.pagesVersion += 1 } catch { model.report(error) } }
    }
}

struct PageRow: View {
    let page: PageSummary
    let children: Int

    var body: some View {
        HStack(spacing: 12) {
            Group {
                if let icon = page.icon, !icon.isEmpty {
                    Text(icon).font(.title3)
                } else {
                    Image(systemName: page.isFolder ? "folder" : "doc.text").foregroundStyle(page.isFolder ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
                }
            }
            .frame(width: 28)
            VStack(alignment: .leading, spacing: 2) {
                Text(page.displayTitle)
                    .bookmarkioFont(.body, weight: .medium)
                    .foregroundStyle(page.title.isEmpty ? .secondary : .primary)
                    .lineLimit(2)
                if page.isFolder {
                    Text(children == 1 ? "1 item" : "\(children) items").bookmarkioFont(.footnote).foregroundStyle(.secondary)
                } else if let excerpt = page.excerpt, !excerpt.isEmpty {
                    Text(excerpt).bookmarkioFont(.footnote).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            Spacer(minLength: 0)
            if !page.isFolder, let date = page.updatedDate {
                Text(date.listStamp).bookmarkioFont(.footnote).foregroundStyle(.tertiary).monospacedDigit()
            }
        }
        .padding(.vertical, 2)
    }
}

/// A folder takes the pages dropped on it; a page takes posts, as mentions at its end.
private struct DropOnPage: ViewModifier {
    let page: PageSummary
    @Environment(PagesStore.self) private var store
    @Environment(AppModel.self) private var model
    @Environment(\.client) private var client

    func body(content: Content) -> some View {
        if page.isFolder {
            content.dropDestination(for: String.self) { ids, _ in
                let moving = store.pages.filter { ids.contains($0.id) && store.folders(excluding: $0).contains(page) }
                act { for dropped in moving { try await store.move(dropped, to: page.id, client: $0) } }
                return !moving.isEmpty
            }
        } else {
            content.dropDestination(for: DraggedPost.self) { posts, _ in
                act { for post in posts { try await $0.mention(bookmark: post.id, inPage: page.id) } }
                return true
            }
        }
    }

    private func act(_ work: @escaping (BookmarkioClient) async throws -> Void) {
        guard let client else { return }
        Task {
            do { try await work(client) } catch { model.report(error) }
            model.pagesVersion += 1
        }
    }
}

/// Where to move a page: the top level or any folder not inside it.
private struct MoveSheet: View {
    let page: PageSummary
    let onPick: (String?) -> Void
    @Environment(PagesStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Button { onPick(nil); dismiss() } label: {
                    Label("Pages", systemImage: "tray.full")
                }
                .disabled(page.parentId == nil)
                ForEach(store.folders(excluding: page)) { folder in
                    Button { onPick(folder.id); dismiss() } label: {
                        Label(folder.displayTitle, systemImage: "folder")
                    }
                    .disabled(page.parentId == folder.id)
                }
            }
            .bookmarkioFont(.body)
            .navigationTitle("Move “\(page.displayTitle)”")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction) } }
        }
        .presentationDetents([.medium, .large])
    }
}
