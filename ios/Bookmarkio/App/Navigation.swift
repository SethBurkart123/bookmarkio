import SwiftUI

/// A screen any navigation stack in the app can push, and any window can open on its own.
enum Route: Hashable, Codable {
    /// A post, with the moment in its video a citation or search result points to.
    case bookmark(String, seconds: Int? = nil)
    /// "<page id>" for a page of your own, "<owner id>/<page id>" for one shared with you.
    case page(String)
    case folder(String)
    case library(LibraryQuery)
    case tags
    case suggestedTags
    /// The map of every page and the links between them.
    case graph

    /// A folder opens as its list, a page in the editor.
    init(_ page: PageSummary) {
        self = page.isFolder ? .folder(page.id) : .page(page.id)
    }

    @MainActor @ViewBuilder var screen: some View {
        switch self {
        case let .bookmark(id, seconds): BookmarkDetailView(id: id, seconds: seconds)
        case let .page(id): PageEditorView(id: id)
        case let .folder(id): PagesList(folder: id)
        case let .library(query): BookmarkList(query: query)
        case .tags: TagsView()
        case .suggestedTags: SuggestedTagsView()
        case .graph:
            WebSurface(route: .graph)
                .ignoresSafeArea(.container, edges: .bottom)
                .navigationTitle("Graph")
                .navigationBarTitleDisplayMode(.inline)
        }
    }
}

extension View {
    /// Where a tap on a post, a page or a folder goes, wherever it is in the app. One route put in another's place is
    /// another screen, not that one updated.
    func withRoutes() -> some View {
        navigationDestination(for: Route.self) { $0.screen.id($0) }
    }
}

/// What a list has open: the row picked in it, and what was opened from there.
struct Opened: Hashable {
    var selection: Route?
    var path: [Route] = []

    mutating func follow(_ change: TagChange) {
        stack = stack.map { route in
            guard case var .library(query) = route else { return route }
            query.follow(change)
            return .library(query)
        }
    }

    /// Both as one stack, for a narrow screen.
    var stack: [Route] {
        get { (selection.map { [$0] } ?? []) + path }
        set { self = Opened(selection: newValue.first, path: Array(newValue.dropFirst())) }
    }
}

struct RouteAction {
    let run: (Route) -> Void
    func callAsFunction(_ route: Route) { run(route) }
}

struct CloseAction {
    let run: () -> Void
    func callAsFunction() { run() }
}

extension EnvironmentValues {
    /// Opens a screen from the current one: pushed over it, or beside the list on a wide screen.
    @Entry var openRoute = RouteAction { _ in }
    /// On a wide screen, the row a list has open beside it: lists select their rows with it.
    @Entry var routeSelection: Binding<Route?>? = nil
    /// Set on the first screen beside a list or in a window of its own, which has nothing to go back to; a pushed one dismisses.
    @Entry var closeRoot: CloseAction? = nil
}

/// A List whose rows, on a wide screen, open beside it as its selection; while selecting many, picks them instead.
struct RouteList<Content: View>: View {
    @Binding var picked: Set<Route>
    @ViewBuilder let content: Content
    @Environment(\.routeSelection) private var selection
    @Environment(\.editMode) private var editMode

    init(picked: Binding<Set<Route>> = .constant([]), @ViewBuilder content: () -> Content) {
        _picked = picked
        self.content = content()
    }

    var body: some View {
        List(selection: rows) { content }
    }

    /// None on a narrow screen, where a selectable list would take the taps that follow its links.
    private var rows: Binding<Set<Route>>? {
        if editMode?.wrappedValue.isEditing == true { return $picked }
        return selection.map { selection in
            Binding { selection.wrappedValue.map { [$0] } ?? [] } set: { if let row = $0.first { selection.wrappedValue = row } }
        }
    }
}

/// A list and what it opens: side by side on a wide screen, pushed over the list on a narrow one.
struct ListDetail<Content: View>: View {
    @Binding var opened: Opened
    @ViewBuilder let list: Content
    @Environment(\.horizontalSizeClass) private var width

    var body: some View {
        if width == .compact {
            NavigationStack(path: $opened.stack) { list.withRoutes() }
                .environment(\.openRoute, RouteAction { opened.stack.append($0) })
        } else {
            NavigationSplitView {
                list
                    .toolbar(removing: .sidebarToggle) // the tabs' sidebar has the one button
                    .environment(\.routeSelection, Binding { opened.selection } set: { opened = Opened(selection: $0) })
                    .environment(\.openRoute, RouteAction { opened = Opened(selection: $0) })
            } detail: {
                NavigationStack(path: $opened.path) {
                    Group {
                        if let selection = opened.selection {
                            selection.screen
                                .id(selection) // another row is another screen, not this one updated
                                .environment(\.closeRoot, CloseAction { if opened.selection == selection { opened = Opened() } })
                        } else {
                            ContentUnavailableView("Nothing Open", systemImage: "sidebar.left")
                        }
                    }
                    .withRoutes()
                }
                .environment(\.openRoute, RouteAction { opened.path.append($0) })
            }
        }
    }
}

/// One post or page in a window of its own; what it opens pushes inside it.
struct RouteWindow: View {
    let route: Route
    @State private var path: [Route] = []
    @Environment(\.dismissWindow) private var dismissWindow

    var body: some View {
        NavigationStack(path: $path) {
            route.screen
                .environment(\.closeRoot, CloseAction { dismissWindow() })
                .withRoutes()
        }
        .environment(\.openRoute, RouteAction { path.append($0) })
    }
}

/// Opens a post or page in a window of its own, where the device has windows.
struct NewWindowButton: View {
    let route: Route
    @Environment(\.openWindow) private var openWindow
    @Environment(\.supportsMultipleWindows) private var supportsMultipleWindows

    var body: some View {
        if supportsMultipleWindows {
            Button("Open in New Window", systemImage: "macwindow.badge.plus") { openWindow(value: route) }
        }
    }
}
