import SwiftUI

/// One level of the desktop's notes tree: a folder opens as its own list, a page in the editor.
struct PagesList: View {
    /// The folder's id, or nil for the top level.
    let folder: String?
    @Environment(Account.self) private var account
    @Environment(\.openRoute) private var openRoute
    @Environment(\.openLink) private var openLink
    @State private var pasting = false
    @State private var address = ""
    @State private var renaming: PageSummary?
    @State private var newTitle = ""
    @State private var namingFolder = false
    @State private var sharing: PageSummary?
    @State private var deleting: PageSummary?
    @State private var moving: PageSummary?

    var body: some View {
        let store = account.pages, items = store.children(of: folder)
        RouteList {
            if folder == nil, !store.shared.isEmpty {
                Section("Shared with You") {
                    ForEach(store.shared) { shared in
                        NavigationLink(value: Route.page(shared.id)) {
                            Label {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(shared.page.displayTitle).bookmarkioFont(.body, weight: .medium).lineLimit(2)
                                    Text("\(shared.ownerEmail) · \(shared.role.label)")
                                        .bookmarkioFont(.footnote).foregroundStyle(.secondary)
                                }
                            } icon: {
                                PersonAvatar(name: shared.ownerEmail, color: "")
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
                        if !page.isFolder { NewWindowButton(route: .page(page.id)) }
                        Button("Rename", systemImage: "pencil") { newTitle = page.title; renaming = page }
                        Button("Move", systemImage: "folder") { moving = page }
                        Button("Share", systemImage: "person.crop.circle.badge.plus") { sharing = page }
                        Divider()
                        Button("Delete", systemImage: "trash", role: .destructive) { deleting = page }
                    }
                }
            } header: {
                if folder == nil, !store.shared.isEmpty { Text("Your Pages") }
            }
        }
        .listStyle(.plain)
        .rows()
        .navigationTitle(folder.map { store.page($0)?.displayTitle ?? "" } ?? "Pages")
        .toolbarTitleDisplayMode(folder == nil ? .large : .inline)
        .toolbar {
            if folder == nil {
                ToolbarItem(placement: .primaryAction) {
                    Button("Graph", systemImage: "point.3.connected.trianglepath.dotted") { openRoute(.graph) }
                }
            } else if let page = folder.flatMap(store.page) {
                ToolbarItem(placement: .primaryAction) {
                    Button("Share", systemImage: "person.crop.circle.badge.plus") { sharing = page }
                }
            }
            ToolbarItem(placement: .primaryAction) {
                // A tap makes a page; a long press offers a folder too.
                Menu {
                    Button("New Page", systemImage: "doc.badge.plus") { newPage() }
                    Button("New Folder", systemImage: "folder.badge.plus") { newTitle = ""; namingFolder = true }
                    Divider()
                    Button("Open Link…", systemImage: "link") { address = ""; pasting = true }
                } label: {
                    Label("New", systemImage: "square.and.pencil")
                } primaryAction: {
                    newPage()
                }
            }
        }
        .refreshable { await account.refresh() }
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
        .alert("Open Link", isPresented: $pasting) {
            TextField("https://server/p/…", text: $address)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("Cancel", role: .cancel) {}
            Button("Open") { open(address) }
        } message: {
            Text("Paste a page's link.")
        }
        .alert("Rename", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Title", text: $newTitle)
            Button("Cancel", role: .cancel) {}
            Button("Rename") { if let page = renaming { rename(page) } }
        }
        .alert("New Folder", isPresented: $namingFolder) {
            TextField("Name", text: $newTitle)
            Button("Cancel", role: .cancel) {}
            Button("Create") { newFolder() }
        }
        .confirmationDialog(deleting?.isFolder == true ? "Delete this folder and everything in it?" : "Delete this page?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { page in
            Button("Delete", role: .destructive) { act { try await store.delete(page.id) } }
        }
        .sheet(item: $sharing) { page in
            PageShareSheet(page: PageAddress(id: page.id), title: page.title)
        }
        .sheet(item: $moving) { page in
            MoveSheet(page: page) { target in act { try await store.move(page, to: target) } }
        }
    }

    private func open(_ address: String) {
        if let link = URL(string: address.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap(PageLink.init) {
            openLink(link)
        } else {
            account.report(ServerError(status: 0, message: "That isn't a page's link."))
        }
    }

    private func newPage() {
        act { openRoute(.page(try await account.pages.create(in: folder).id)) }
    }

    private func newFolder() {
        let title = newTitle.trimmingCharacters(in: .whitespaces)
        act { try await account.pages.create(in: folder, kind: "folder", title: title) }
    }

    private func rename(_ page: PageSummary) {
        let title = newTitle.trimmingCharacters(in: .whitespaces)
        act { try await account.pages.rename(page, to: title) }
    }

    private func act(_ change: @escaping () async throws -> Void) {
        Task { do { try await change() } catch { account.report(error) } }
    }
}

struct PageRow: View {
    let page: PageSummary
    let children: Int
    @Environment(\.dynamicTypeSize) private var textSize

    var body: some View {
        HStack(spacing: 12) {
            Label {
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
            } icon: {
                if let icon = page.icon, !icon.isEmpty {
                    Text(icon).font(.title3)
                } else {
                    Image(systemName: page.isFolder ? "folder" : "doc.text").foregroundStyle(page.isFolder ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
                }
            }
            Spacer(minLength: 0)
            if !page.isFolder, !textSize.isAccessibilitySize, let date = page.updatedDate {
                Text(date.listStamp).bookmarkioFont(.footnote).foregroundStyle(.secondary).monospacedDigit()
            }
        }
        .padding(.vertical, 2)
    }
}

/// A folder takes the pages dropped on it; a page takes posts, as mentions at its end, and a database as rows.
private struct DropOnPage: ViewModifier {
    let page: PageSummary
    @Environment(Account.self) private var account

    func body(content: Content) -> some View {
        if page.isFolder {
            content.dropDestination(for: String.self) { ids, _ in
                let store = account.pages
                let moving = store.pages.filter { ids.contains($0.id) && store.folders(excluding: $0).contains(page) }
                act { for dropped in moving { try await store.move(dropped, to: page.id) } }
                return !moving.isEmpty
            }
        } else {
            content.dropDestination(for: DraggedPost.self) { posts, _ in
                act {
                    for post in posts {
                        if page.isDatabase { try await account.client.add(bookmark: post.id, toDatabase: page.id) }
                        else { try await account.client.mention(bookmark: post.id, inPage: page.id) }
                    }
                }
                return true
            }
        }
    }

    private func act(_ work: @escaping () async throws -> Void) {
        Task { do { try await work() } catch { account.report(error) } }
    }
}

/// Where to move a page: the top level or any folder not inside it.
private struct MoveSheet: View {
    let page: PageSummary
    let onPick: (String?) -> Void
    @Environment(Account.self) private var account
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Button { onPick(nil); dismiss() } label: {
                    Label("Pages", systemImage: "tray.full")
                }
                .disabled(page.parentId == nil)
                ForEach(account.pages.folders(excluding: page)) { folder in
                    Button { onPick(folder.id); dismiss() } label: {
                        Label(folder.displayTitle, systemImage: "folder")
                    }
                    .disabled(page.parentId == folder.id)
                }
            }
            .rows()
            .navigationTitle("Move “\(page.displayTitle)”")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction) } }
        }
        .presentationDetents([.medium, .large])
    }
}
