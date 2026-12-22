import SwiftUI
import WidgetKit

@main
struct BookmarkioApp: App {
    @State private var model = AppModel()
    /// The whole app's: in front while any of its windows is.
    @Environment(\.scenePhase) private var scenePhase

    init() {
        Theme.registerAppearance()
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .modifier(OpensLinks())
                .environment(model)
                .tint(Theme.brand)
        }
        .commands { AppCommands() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background {
                model.account?.stopSync()
                WidgetCenter.shared.reloadAllTimelines()
            }
            if phase == .active { model.account?.startSync() }
        }
        WindowGroup(for: Route.self) { $route in
            RootView(route: route)
                .environment(model)
                .tint(Theme.brand)
        }
    }
}

/// Connect first; the library once a server is signed in.
struct RootView: View {
    /// What a window of its own shows; none for the app's tabs.
    var route: Route?
    @State private var link: PageLink?
    @Environment(AppModel.self) private var model

    var body: some View {
        Group {
            if let account = model.account {
                Group {
                    if let route { RouteWindow(route: route) } else { MainTabs() }
                }
                .environment(account)
                .id(ObjectIdentifier(account)) // a new account starts every screen afresh
            } else {
                ConnectFlow()
            }
        }
        .animation(.smooth, value: model.account == nil)
        .environment(\.openLink, OpenLinkAction { link = $0 })
        .fullScreenCover(item: $link) { LinkedPageCover(link: $0).id($0) }
        .onChange(of: Launch.shared.link, initial: true) { _, next in
            guard route == nil, case let .link(page) = next else { return }
            Launch.shared.link = nil
            link = page
        }
        .alert(model.alert?.title ?? "", isPresented: Binding(get: { model.alert != nil }, set: { if !$0 { model.alert = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(model.alert?.message ?? "")
        }
    }
}

struct MainTabs: View {
    @Environment(Account.self) private var account
    @Environment(\.horizontalSizeClass) private var width
    @Environment(\.dynamicTypeSize) private var textSize
    @State private var tab: AppTab = .library(LibraryQuery())
    /// Which tabs the iPad's tab bar and sidebar show, as the reader arranged them.
    @AppStorage("tabs") private var customization = TabViewCustomization()
    /// What each tab has open, kept while you switch between them.
    @State private var open: [AppTab: Opened] = [:]
    @State private var command: AppCommand?
    @State private var adding = false
    @State private var namingFolder = false
    @State private var folderName = ""

    var body: some View {
        let _ = textSize // the sidebar's icons are drawn at its size
        TabView(selection: Binding { current(after: account.tagChange) } set: { tab = $0 }) {
            library("Library", icon("books.vertical"), LibraryQuery())
            // The rest of the desktop's sidebar lives in the iPad's. A phone's tab bar ignores defaultVisibility, so it never gets them.
            if width == .regular {
                library("Inbox", icon("tray"), LibraryQuery(status: .inbox)).customizationID("inbox").defaultVisibility(.hidden, for: .tabBar)
                library("Archive", icon("archivebox"), LibraryQuery(status: .archive)).customizationID("archive").defaultVisibility(.hidden, for: .tabBar)
            }
            Tab(value: AppTab.pages) {
                ListDetail(opened: opened(.pages)) { PagesList(folder: nil) }
            } label: {
                Label { Text("Pages") } icon: { icon("doc.text") }
            }
            if width == .regular, let facets = account.facets {
                TabSection("Tags") {
                    ForEach(facets.tags.filter { $0.count > 0 }) { tag in
                        library(tag.name, tag.mark, LibraryQuery(tag: tag.name))
                    }
                }
                .sectionActions {
                    Button {
                        tab = .library(LibraryQuery())
                        open[tab] = Opened(selection: .tags)
                    } label: {
                        Label { Text("Edit Tags") } icon: { icon("tag") }
                    }
                }
                .customizationID("tags")
                .defaultVisibility(.hidden, for: .tabBar)
                TabSection("Platforms") {
                    ForEach(facets.plugins) { platform in
                        library(platform.name, account.icons[platform.id].map { Image(uiImage: $0.inSymbolColumn) } ?? icon(platform.id == "web" ? "globe" : "square.grid.2x2"), LibraryQuery(plugin: platform.id))
                        ForEach(platform.ownCollections, id: \.name) { collection in
                            library(collection.name, icon("list.bullet"), LibraryQuery(plugin: platform.id, collection: collection.name))
                        }
                    }
                }
                .customizationID("platforms")
                .defaultVisibility(.hidden, for: .tabBar)
            }
            Tab(value: AppTab.settings) {
                SettingsView()
            } label: {
                Label { Text("Settings") } icon: { icon("gearshape") }
            }
            Tab(value: AppTab.search, role: .search) {
                SearchView(opened: opened(.search))
            } label: {
                Label { Text("Search") } icon: { icon("magnifyingglass") }
            }
        }
        .tabViewStyle(.sidebarAdaptable)
        .tabViewCustomization($customization)
        .onChange(of: width) {
            if width == .compact, case let .library(query) = tab, query != LibraryQuery() { tab = .library(LibraryQuery()) }
        }
        .onChange(of: account.tagChange) { _, change in
            if let change { follow(change) }
        }
        .background {
            if width == .regular {
                SidebarMenu(actions: [
                    UIAction(title: "New Page", image: UIImage(systemName: "doc.badge.plus")) { _ in perform(.newPage) },
                    UIAction(title: "New Folder", image: UIImage(systemName: "folder.badge.plus")) { _ in perform(.newFolder) },
                    UIAction(title: "Add Link", image: UIImage(systemName: "link.badge.plus")) { _ in perform(.addLink) },
                    UIAction(title: "Refresh", image: UIImage(systemName: "arrow.clockwise")) { _ in perform(.refresh) },
                ])
            }
        }
        .focusedSceneValue(\.appCommand, $command)
        .onChange(of: command) { _, next in
            guard let next else { return }
            command = nil
            perform(next)
        }
        .sheet(isPresented: $adding) { AddBookmarkSheet() }
        .alert("New Folder", isPresented: $namingFolder) {
            TextField("Name", text: $folderName)
            Button("Cancel", role: .cancel) {}
            Button("Create") { create(kind: "folder", title: folderName.trimmingCharacters(in: .whitespaces)) }
        }
        .task { WebPage.prepare(account) }
        .onChange(of: Launch.shared.link, initial: true) { _, link in
            if let link { follow(link) }
        }
    }

    /// A symbol for the sidebar's icon column. A phone's tab bar takes the symbol itself, which it fills and sizes.
    private func icon(_ name: String) -> Image {
        guard width == .regular else { return Image(systemName: name) }
        return Image(uiImage: UIImage(systemName: name)!.inSymbolColumn)
    }

    private func library(_ name: String, _ icon: Image, _ query: LibraryQuery) -> some TabContent<AppTab> {
        Tab(value: AppTab.library(query)) {
            LibraryView(query: query, opened: opened(.library(query)))
        } label: {
            Label { Text(name) } icon: { icon }
        }
    }

    /// The tab in front, or the one that took its place when its tag was renamed or deleted. The TabView has to be told
    /// in the same update: one whose selection vanishes picks another.
    private func current(after change: TagChange?) -> AppTab {
        guard let change, account.facets?.tags.contains(where: { $0.name == change.from }) != true else { return tab }
        return tab.following(change)
    }

    /// Open filters go with a changed tag, and what its tab had open moves to the new one.
    private func follow(_ change: TagChange) {
        for key in open.keys { open[key]?.follow(change) }
        for key in open.keys.filter({ $0.following(change) != $0 }) {
            open[key.following(change)] = open.removeValue(forKey: key)
        }
        tab = tab.following(change)
    }

    private func opened(_ tab: AppTab) -> Binding<Opened> {
        Binding { open[tab] ?? Opened() } set: { open[tab] = $0 }
    }

    private func perform(_ command: AppCommand) {
        switch command {
        case let .show(next): tab = next
        case .addLink: adding = true
        case .newFolder: folderName = ""; namingFolder = true
        case .newPage: create()
        case .refresh: Task { await account.refresh() }
        }
    }

    /// Opens what the widget, Spotlight or a shortcut asked for, over what its tab has open.
    private func follow(_ link: AppLink) {
        switch link {
        case .addLink: break
        case let .bookmark(id): show(.bookmark(id), in: .library(LibraryQuery()))
        case let .page(id): show(.page(id), in: .pages)
        case .link, .connect, .reset: return // RootView opens the first, OpensLinks asks about the others
        }
        adding = link == .addLink
        Launch.shared.link = nil
    }

    private func show(_ route: Route, in next: AppTab) {
        tab = next
        open[next] = Opened(selection: route)
    }

    /// Makes a page or folder at the top level and opens it in Pages.
    private func create(kind: String? = nil, title: String = "") {
        Task {
            do {
                let page = try await account.pages.create(in: nil, kind: kind, title: title)
                show(Route(page), in: .pages)
            } catch { account.report(error) }
        }
    }
}

enum AppTab: Hashable {
    case library(LibraryQuery), pages, search, settings

    func following(_ change: TagChange) -> AppTab {
        guard case var .library(query) = self else { return self }
        query.follow(change)
        return .library(query)
    }
}

/// What the menu bar asks of the window in front.
enum AppCommand: Hashable { case show(AppTab), newPage, newFolder, addLink, refresh }

/// The post open in the window in front, for the menu bar.
struct PostActions: Equatable {
    let id: String
    let archived: Bool
    let archive, tags, delete: () -> Void

    // Closures never compare equal: the menu bar would rebuild on every update, and redraw the screen that set it.
    static func == (a: Self, b: Self) -> Bool { a.id == b.id && a.archived == b.archived }
}

extension FocusedValues {
    @Entry var appCommand: Binding<AppCommand?>?
    @Entry var openPost: PostActions?
}

/// The menu bar, whose keys also show when ⌘ is held: the desktop's actions, with ⌘ for its bare keys.
struct AppCommands: Commands {
    @FocusedValue(\.appCommand) private var command
    @FocusedValue(\.openPost) private var post

    var body: some Commands {
        CommandGroup(after: .newItem) {
            Group {
                Button("New Page") { command?.wrappedValue = .newPage }.keyboardShortcut("n")
                Button("New Folder") { command?.wrappedValue = .newFolder }.keyboardShortcut("n", modifiers: [.command, .shift])
                Button("Add Link") { command?.wrappedValue = .addLink }.keyboardShortcut("l")
            }
            .disabled(command == nil)
        }
        CommandMenu("Post") {
            Group {
                Button(post?.archived == true ? "Move to Inbox" : "Archive") { post?.archive() }.keyboardShortcut("e")
                Button("Tags") { post?.tags() }.keyboardShortcut("t")
                Button("Delete") { post?.delete() }.keyboardShortcut(.delete)
            }
            .disabled(post == nil)
        }
        CommandMenu("Go") {
            Group {
                Button("Library") { command?.wrappedValue = .show(.library(LibraryQuery())) }.keyboardShortcut("1")
                Button("Pages") { command?.wrappedValue = .show(.pages) }.keyboardShortcut("2")
                Button("Settings") { command?.wrappedValue = .show(.settings) }.keyboardShortcut("3")
                Button("Search") { command?.wrappedValue = .show(.search) }.keyboardShortcut("f")
                Divider()
                Button("Refresh") { command?.wrappedValue = .refresh }.keyboardShortcut("r")
            }
            .disabled(command == nil)
        }
    }
}
