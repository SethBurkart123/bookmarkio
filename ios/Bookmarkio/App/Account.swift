import SwiftUI

/// The signed-in account and everything its screens share: its library and pages, kept on this device, and the platforms
/// and tags for filters. Signing out drops the whole object, so an answer that arrives late changes nothing.
@MainActor @Observable
final class Account {
    let client: BookmarkioClient
    let store: DeviceStore
    let library: Library
    let pages: PagesStore
    private(set) var facets: Facets?
    /// Each platform's mark by id, as desktop draws it: its logo, else its site's favicon.
    private(set) var icons: [String: UIImage] = [:]
    /// The last tag renamed or deleted here, for open filters to follow.
    private(set) var tagChange: TagChange?
    /// Whether the server answers now; nil until it has been asked.
    private(set) var online: Bool?
    /// Set while this device ends its own session, so the server refusing it is no news.
    @ObservationIgnored var endingSession = false
    @ObservationIgnored private weak var app: AppModel?
    @ObservationIgnored private var following: Task<Void, Never>?
    @ObservationIgnored private var prefetching: Task<Void, Never>?

    init(client: BookmarkioClient, app: AppModel) {
        self.client = client
        self.app = app
        store = DeviceStore(client: client)
        library = Library(client: client, store: store)
        pages = PagesStore(client: client, store: store)
        facets = store.value("facets")
        library.refused = { [weak self] in self?.report($0) }
        Task { await loadIcons() }
    }

    /// Keeps this device in step while the app is in front, reconnecting when the server or network drops.
    func startSync() {
        guard following == nil else { return }
        following = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    try await self?.follow()
                } catch let error as ServerError where error.signedOut {
                    self?.report(error)
                    return
                } catch {}
                if Task.isCancelled { return }
                self?.online = false
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    func stopSync() {
        following?.cancel()
        following = nil
        prefetching?.cancel()
        prefetching = nil
    }

    private func follow() async throws {
        try await library.follow { [weak self] in
            self?.online = true
            Task { await self?.catchUp() }
        } changed: { [weak self] kinds in
            if kinds.contains("tags") || kinds.contains("bookmark") { Task { await self?.loadFacets() } }
            if kinds.contains("bookmark") { self?.prefetch() }
            if kinds.contains("page") || kinds.contains("page.deleted") { Task { try? await self?.pages.reload() } }
        }
    }

    /// Asked for by hand: connects again at once, which brings what changed, and says so when the server can't be reached.
    func refresh() async {
        stopSync()
        startSync()
        do { try await pages.reload() } catch { report(error) }
    }

    /// On every new connection: sends what waited for it, and takes what the library's own events don't carry.
    private func catchUp() async {
        library.send()
        WebPage.serverIsBack()
        prefetch()
        await loadFacets()
        do { try await pages.reload() } catch { report(error, quiet: true) }
    }

    /// Downloads what isn't on this device yet, unless that's under way already.
    private func prefetch() {
        guard prefetching == nil else { return }
        prefetching = Task { [weak self] in
            await self?.library.prefetch()
            if !Task.isCancelled { self?.prefetching = nil }
        }
    }

    /// Removes the downloaded files and doesn't fetch them again by itself: each comes back when its post is opened or changes.
    func removeDownloads() async {
        let running = prefetching
        running?.cancel()
        await running?.value // a file on its way would land after the removal
        library.skipPrefetch()
        store.removeMedia()
        prefetching = nil
    }

    func loadFacets() async {
        do {
            let next = try await client.facets()
            facets = next
            store.keep(next, as: "facets")
        } catch { report(error, quiet: true) }
        await loadIcons()
    }

    private func loadIcons() async {
        guard let shown = facets?.plugins else { return }
        let fetched = try? await client.plugins()
        if let fetched { store.keep(fetched, as: "plugins") }
        guard let plugins = fetched ?? store.value("plugins") else { return }
        for plugin in plugins where icons[plugin.id] == nil && shown.contains(where: { $0.id == plugin.id }) {
            guard let page = plugin.iconPage, let host = page.host() else { continue }
            var image = UIImage.logo(host: host)
            if image == nil, let favicon = URL(string: "/favicon.ico", relativeTo: page), let (data, _) = try? await URLSession.shared.data(from: favicon) {
                image = UIImage(data: data)
            }
            // One size for logos and favicons alike; a favicon keeps its colours rather than taking the sidebar's tint.
            // Drawn finely enough to stay sharp at the largest text size.
            let format = UIGraphicsImageRendererFormat()
            format.scale = 8
            icons[plugin.id] = image.map { image in
                UIGraphicsImageRenderer(size: CGSize(width: 20, height: 20), format: format).image { _ in image.draw(in: CGRect(x: 0, y: 0, width: 20, height: 20)) }
                    .withRenderingMode(image.renderingMode == .alwaysTemplate ? .alwaysTemplate : .alwaysOriginal)
            }
        }
    }

    /// Renames, recolours or re-icons a tag, showing it at once.
    func save(_ tag: Facets.Tag, as name: String, color: String?, icon: String?) async {
        do {
            try await client.saveTag(tag.name, as: name, color: color, icon: icon)
            if let at = facets?.tags.firstIndex(where: { $0.name == tag.name }) {
                facets?.tags[at] = Facets.Tag(name: name, count: tag.count, color: color, icon: icon)
            }
            if name != tag.name { changed(tag.name, to: name) }
        } catch { report(error) }
        await loadFacets()
    }

    func delete(_ tag: Facets.Tag) async {
        do {
            try await client.deleteTag(tag.name)
            facets?.tags.removeAll { $0.name == tag.name }
            changed(tag.name, to: nil)
        } catch { report(error) }
        await loadFacets()
    }

    private func changed(_ tag: String, to name: String?) {
        library.retag { post in post.tags = post.tags.compactMap { $0 == tag ? name : $0 } }
        tagChange = TagChange(from: tag, to: name)
    }

    func platformName(_ id: String) -> String {
        facets?.plugins.first { $0.id == id }?.name ?? id.capitalized
    }

    /// Every failure lands here, so no screen needs its own error UI. A refused session goes back to Connect. `quiet` is
    /// for reading what this device may have anyway: an unreachable server is then no news.
    func report(_ error: Error, quiet: Bool = false) {
        guard let app, app.account === self, !error.isCancelled else { return }
        if (error as? ServerError)?.signedOut == true {
            if !endingSession { app.signedOut(self) }
        } else if error.isUnreachable {
            if quiet, library.ready { return }
            app.alert = ("Can't reach your server", "Check that \(ServerAddress.display(client.server)) is running and that this \(UIDevice.current.model) is on the same network or tailnet.")
        } else {
            app.alert = ("Something went wrong", error.localizedDescription)
        }
    }
}
