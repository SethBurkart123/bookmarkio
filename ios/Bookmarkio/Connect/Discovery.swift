import Foundation
import Network

/// The Bookmarkio servers advertising themselves on this network (sync-server/advertise.ts).
@MainActor @Observable
final class Discovery: NSObject, NetServiceDelegate {
    struct Server: Identifiable {
        let name: String
        let url: URL
        var id: URL { url }
    }

    private(set) var servers: [Server] = []
    @ObservationIgnored private var browser: NWBrowser?
    @ObservationIgnored private var services: [String: NetService] = [:]
    private var addresses: [String: URL] = [:] { didSet { list() } }

    func start() {
        let browser = NWBrowser(for: .bonjour(type: "_bookmarkio._tcp", domain: nil), using: .tcp)
        browser.browseResultsChangedHandler = { [weak self] results, _ in
            MainActor.assumeIsolated { self?.found(results) }
        }
        browser.start(queue: .main)
        self.browser = browser
    }

    func stop() {
        browser?.cancel()
        browser = nil
        found([])
    }

    /// NWBrowser only names a service. NetService also says its host name, which outlives the addresses behind it.
    private func found(_ results: Set<NWBrowser.Result>) {
        var next: [String: NetService] = [:]
        for result in results {
            guard case let .service(name, type, domain, _) = result.endpoint else { continue }
            if let service = services[name] {
                next[name] = service
            } else {
                let service = NetService(domain: domain, type: type, name: name)
                service.delegate = self
                service.resolve(withTimeout: 10)
                next[name] = service
            }
        }
        services = next
        addresses = addresses.filter { next[$0.key] != nil }
    }

    /// One row per address: a server can be advertised under more than one name.
    private func list() {
        var seen: Set<URL> = []
        servers = addresses.sorted { $0.key.localizedStandardCompare($1.key) == .orderedAscending }
            .filter { seen.insert($0.value).inserted }
            .map { Server(name: $0.key, url: $0.value) }
    }

    nonisolated func netServiceDidResolveAddress(_ sender: NetService) {
        let (name, host, port) = (sender.name, sender.hostName, sender.port)
        guard let host, let url = URL(string: "http://\(host.hasSuffix(".") ? String(host.dropLast()) : host):\(port)") else { return }
        MainActor.assumeIsolated { addresses[name] = url }
    }
}
