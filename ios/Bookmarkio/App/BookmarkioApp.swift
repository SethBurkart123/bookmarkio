import SwiftUI

@main
struct BookmarkioApp: App {
    @State private var model = AppModel()

    init() {
        Theme.registerAppearance()
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .tint(Theme.brand)
        }
        .commands { AppCommands() }
        WindowGroup(for: String.self) { $window in
            RootView(window: window)
                .environment(model)
                .tint(Theme.brand)
        }
    }
}

/// Connect first; the library once a server is signed in.
struct RootView: View {
    /// A window of its own for one post or page ("post/<id>", "page/<id>"); none for the app's tabs.
    var window: String?
    @Environment(AppModel.self) private var model

    var body: some View {
        Group {
            if let client = model.client {
                Group {
                    if let route = window.flatMap(Route.init(window:)) { RouteWindow(route: route) } else { MainTabs() }
                }
                .environment(\.client, client)
                .id(client.server.absoluteString + client.email) // a new account starts every screen afresh
            } else {
                ConnectFlow()
            }
        }
        .animation(.smooth, value: model.client == nil)
        .onReceive(NotificationCenter.default.publisher(for: .bookmarkioSignedOut)) { _ in
            if model.client != nil { model.report(ServerError(status: 401, message: "Signed out")) }
        }
        .alert(model.alert?.title ?? "", isPresented: Binding(get: { model.alert != nil }, set: { if !$0 { model.alert = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(model.alert?.message ?? "")
        }
    }
}

struct MainTabs: View {
    @Environment(AppModel.self) private var model
    @Environment(\.client) private var client
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.horizontalSizeClass) private var width
    @State private var wasInBackground = false
    @State private var tab: AppTab = .library(LibraryQuery())
    /// Which tabs the iPad's tab bar and sidebar show, as the reader arranged them.
    @AppStorage("tabs") private var customization = TabViewCustomization()
    /// What each tab has open, kept while you switch between them.
    @State private var open: [AppTab: Opened] = [:]
    @State private var command: AppCommand?
    /// Shared by every tab: a folder can open from search as well as from Pages.
    @State private var pages = PagesStore()
    @State private var adding = false
    @State private var namingFolder = false
    @State private var folderName = ""

    var body: some View {
        TabView(selection: $tab) {
            library("Library", Image(systemName: "books.vertical"), LibraryQuery())
            // The rest of the desktop's sidebar lives in the iPad's. A phone's tab bar ignores defaultVisibility, so it never gets them.
            if width == .regular {
                library("Inbox", Image(systemName: "tray"), LibraryQuery(status: .inbox)).customizationID("inbox").defaultVisibility(.hidden, for: .tabBar)
                library("Archive", Image(systemName: "archivebox"), LibraryQuery(status: .archive)).customizationID("archive").defaultVisibility(.hidden, for: .tabBar)
            }
            Tab("Pages", systemImage: "doc.text", value: AppTab.pages) {
                ListDetail(opened: opened(.pages)) { PagesList(folder: nil) }
            }
            if width == .regular, let facets = model.facets {
                TabSection("Tags") {
                    ForEach(facets.tags.filter { $0.count > 0 }) { tag in
                        library(tag.name, tag.mark, LibraryQuery(tag: tag.name))
                    }
                }
                .customizationID("tags")
                .defaultVisibility(.hidden, for: .tabBar)
                TabSection("Platforms") {
                    ForEach(facets.plugins) { platform in
                        library(platform.name, model.icons[platform.id].map { Image(uiImage: $0.inSymbolColumn) } ?? Image(systemName: platform.id == "web" ? "globe" : "square.grid.2x2"), LibraryQuery(plugin: platform.id))
                        ForEach(platform.ownCollections, id: \.name) { collection in
                            library(collection.name, Image(systemName: "list.bullet"), LibraryQuery(plugin: "\(platform.id)/\(collection.name)"))
                        }
                    }
                }
                .customizationID("platforms")
                .defaultVisibility(.hidden, for: .tabBar)
            }
            Tab("Settings", systemImage: "gearshape", value: AppTab.settings) {
                SettingsView()
            }
            Tab(value: AppTab.search, role: .search) {
                SearchView(opened: opened(.search))
            }
        }
        .tabViewStyle(.sidebarAdaptable)
        .tabViewCustomization($customization)
        .onChange(of: width) {
            if width == .compact, case let .library(query) = tab, query != LibraryQuery() { tab = .library(LibraryQuery()) }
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
        .environment(pages)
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
        .task {
            if let client { WebSurface.prepare(client) }
            model.startSync()
            await model.loadFacets()
        }
        // Coming back to the app shows what changed meanwhile: a link saved from the share sheet, an edit on desktop.
        .onChange(of: scenePhase) { _, phase in
            if phase == .background {
                wasInBackground = true
                model.stopSync()
            }
            if phase == .active, wasInBackground {
                wasInBackground = false
                model.startSync()
                model.libraryVersion += 1
                model.pagesVersion += 1
            }
        }
        // The page tree reloads here, above every tab, so a folder opened from Search refreshes after an edit too.
        .task(id: model.pagesVersion) {
            guard let client else { return }
            do { try await pages.reload(client: client) } catch { model.report(error) }
        }
    }

    private func library(_ name: String, _ icon: Image, _ query: LibraryQuery) -> some TabContent<AppTab> {
        Tab(value: AppTab.library(query)) {
            LibraryView(query: query, opened: opened(.library(query)))
        } label: {
            Label { Text(name) } icon: { icon }
        }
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
        case .refresh:
            model.libraryVersion += 1
            model.pagesVersion += 1
            Task { await model.loadFacets() }
        }
    }

    /// Makes a page or folder at the top level and opens it in Pages.
    private func create(kind: String? = nil, title: String = "") {
        guard let client else { return }
        Task {
            do {
                let page = try await pages.create(in: nil, kind: kind, title: title, client: client)
                tab = .pages
                open[.pages] = Opened(selection: Route(page))
            } catch { model.report(error) }
        }
    }
}

/// One post or page in a window of its own; what it opens pushes inside it.
struct RouteWindow: View {
    let route: Route
    @State private var path: [Route] = []
    @State private var pages = PagesStore()
    @Environment(\.dismissWindow) private var dismissWindow

    var body: some View {
        NavigationStack(path: $path) { route.screen.withRoutes() }
            .environment(\.openRoute, OpenRouteAction { path.append($0) })
            .environment(\.closeDetail, CloseAction { dismissWindow() })
            .environment(pages)
    }
}

enum AppTab: Hashable { case library(LibraryQuery), pages, search, settings }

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
