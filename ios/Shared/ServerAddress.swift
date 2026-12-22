import Foundation

/// Turns what someone types ("my-mac", "100.101.102.103", "bookmarkio.tail1234.ts.net", "https://notes.example.com")
/// into the addresses worth trying, in order. A desktop app hosting sync and a standalone server answer the same way.
/// Plain http is only tried where the network itself is private (home networks, Tailscale), as docs/sync-server.md asks.
enum ServerAddress {
    /// The standalone sync server's port when nothing else is said (sync-server/index.ts).
    static let defaultPort = 4786

    static func candidates(for input: String) -> [URL] {
        var text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        while text.hasSuffix("/") { text.removeLast() }
        guard !text.isEmpty, !text.contains(" ") else { return [] }

        if text.lowercased().hasPrefix("http://") || text.lowercased().hasPrefix("https://") {
            guard let url = URL(string: text), let host = url.host() else { return [] }
            if url.scheme?.lowercased() == "http", !isLocal(host) { return [] }
            var list = [url]
            if url.port == nil, url.scheme == "http", let withPort = adding(port: defaultPort, to: url) { list.append(withPort) }
            return list
        }

        guard let bare = URL(string: "http://" + text), let host = bare.host(), !host.isEmpty else { return [] }
        let local = isLocal(host)
        let schemes = local ? ["http", "https"] : ["https"]
        var list: [URL] = []
        for scheme in schemes {
            guard let url = URL(string: "\(scheme)://\(text)") else { continue }
            if bare.port == nil, scheme == "http", local, let withPort = adding(port: defaultPort, to: url) { list.append(withPort) }
            list.append(url)
        }
        return list
    }

    /// Addresses on a home network or a tailnet, where plain HTTP is the norm.
    static func isLocal(_ host: String) -> Bool {
        let h = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        // An IPv6 literal: loopback, link-local, or unique local (Tailscale's fd7a:115c:a1e0::/48 is one).
        if h.contains(":") {
            let address = h.split(separator: "%").first.map(String.init) ?? h
            return address == "::1" || address.hasPrefix("fe80:") || address.hasPrefix("fc") || address.hasPrefix("fd")
        }
        if h == "localhost" || h.hasSuffix(".local") || h.hasSuffix(".lan") || h.hasSuffix(".home.arpa") || h.hasSuffix(".ts.net") || !h.contains(".") { return true }
        // An IPv4 literal only: four labels, every one digits 0 to 255, so 10.1.2.3.example.com is a public name.
        let labels = h.split(separator: ".", omittingEmptySubsequences: false)
        let parts = labels.compactMap { label in label.allSatisfy { $0.isASCII && $0.isNumber } ? Int(label) : nil }.filter { $0 <= 255 }
        guard labels.count == 4, parts.count == 4 else { return false }
        switch (parts[0], parts[1]) {
        case (10, _), (127, _), (192, 168): return true
        case (172, 16...31): return true
        case (100, 64...127): return true // Tailscale's addresses
        default: return false
        }
    }

    private static func adding(port: Int, to url: URL) -> URL? {
        var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
        parts?.port = port
        return parts?.url
    }

    /// The address as people say it: no scheme for http, no trailing slash.
    static func display(_ url: URL) -> String {
        var text = url.absoluteString
        if text.hasPrefix("http://") { text.removeFirst(7) }
        while text.hasSuffix("/") { text.removeLast() }
        return text
    }
}
