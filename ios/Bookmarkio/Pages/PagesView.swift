import SwiftUI

/// Pages and folders, as the desktop's notes tree: a folder opens as its own list, a page in the editor.
struct PagesView: View {
    @Environment(PagesStore.self) private var store
    @State private var path = NavigationPath()
    @Environment(AppModel.self) private var model
    @Environment(\.client) private var client

    var body: some View {
        NavigationStack(path: $path) {
            PagesList(folder: nil)
                .withRoutes()
        }
        .environment(\.openRoute, OpenRouteAction { path.append($0) })
        .task(id: model.pagesVersion) {
            guard let client else { return }
            do { try await store.reload(client: client) } catch { model.report(error) }
        }
    }
}

/// One level of the tree.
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
        List {
            if folder == nil, !store.shared.isEmpty {
                Section("Shared with You") {
                    ForEach(store.shared) { shared in
                        NavigationLink(value: Route.page(id: shared.id, title: shared.title)) {
                            HStack(spacing: 12) {
                                PersonAvatar(name: shared.owner.name, color: shared.owner.color, size: 28)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(shared.title.isEmpty ? "Untitled" : shared.title).bookmarkioFont(.body, weight: .medium).lineLimit(2)
                                    Text("\(shared.owner.name) · \(shared.role == "edit" ? "Can edit" : shared.role == "comment" ? "Can comment" : "Can view")")
                                        .bookmarkioFont(.footnote).foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                }
            }
            Section {
                ForEach(items) { page in
                    NavigationLink(value: page.isFolder ? Route.folder(page) : Route.page(id: page.id, title: page.title)) {
                        PageRow(page: page, children: page.isFolder ? store.count(in: page.id) : 0)
                    }
                    .swipeActions(edge: .trailing) {
                        Button("Delete", systemImage: "trash", role: .destructive) { deleting = page }
                        Button("Move", systemImage: "folder") { moving = page }.tint(.indigo)
                    }
                    .contextMenu {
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
        Task { do { try await store.rename(page, to: title, client: client) } catch { model.report(error) } }
    }

    private func delete(_ page: PageSummary) {
        guard let client else { return }
        Task { do { try await store.delete(page, client: client) } catch { model.report(error) } }
    }

    private func move(_ page: PageSummary, to target: String?) {
        guard let client else { return }
        Task { do { try await store.move(page, to: target, client: client) } catch { model.report(error) } }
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
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}
