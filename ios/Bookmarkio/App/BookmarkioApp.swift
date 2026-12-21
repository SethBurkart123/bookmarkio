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
    }
}

/// Connect first; the library once a server is signed in.
struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Group {
            if let client = model.client {
                MainTabs()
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
    @State private var wasInBackground = false
    @State private var tab: AppTab = .library
    /// Shared by every tab: a folder can open from search as well as from Pages.
    @State private var pages = PagesStore()

    var body: some View {
        TabView(selection: $tab) {
            Tab("Library", systemImage: "books.vertical", value: AppTab.library) {
                LibraryView()
            }
            Tab("Pages", systemImage: "doc.text", value: AppTab.pages) {
                PagesView()
            }
            Tab("Settings", systemImage: "gearshape", value: AppTab.settings) {
                SettingsView()
            }
            Tab(value: AppTab.search, role: .search) {
                SearchView()
            }
        }
        .tabViewStyle(.sidebarAdaptable)
        .environment(pages)
        .task {
            if let client { WebSurface.prepare(client) }
            await model.loadFacets()
        }
        // Coming back to the app shows what changed meanwhile: a link saved from the share sheet, an edit on desktop.
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { wasInBackground = true }
            if phase == .active, wasInBackground {
                wasInBackground = false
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
}

enum AppTab: Hashable { case library, pages, search, settings }
