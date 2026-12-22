import CryptoKit
import Foundation

struct ServerError: LocalizedError, CustomLocalizedStringResourceConvertible {
    let status: Int
    let message: String
    var errorDescription: String? { message }
    /// What Shortcuts and Siri say.
    var localizedStringResource: LocalizedStringResource { "\(message)" }
    var signedOut: Bool { status == 401 }
}

extension Error {
    /// The server wasn't there to answer (no network, not on the tailnet, turned off, a proxy without it): the same request may work later.
    var isUnreachable: Bool {
        if let server = self as? ServerError { return (502...504).contains(server.status) }
        return [.cannotConnectToHost, .cannotFindHost, .dnsLookupFailed, .timedOut, .notConnectedToInternet, .networkConnectionLost, .dataNotAllowed, .internationalRoamingOff].contains((self as? URLError)?.code)
    }

    var isCancelled: Bool { self is CancellationError || (self as? URLError)?.code == .cancelled }
}

enum URLPath {
    /// RFC 3986's unreserved characters, ASCII only: everything else in an id is percent-encoded, as
    /// encodeURIComponent does on desktop (Foundation's .alphanumerics would let non-ASCII letters through).
    private static let unreserved = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")

    /// One path segment, percent-encoded.
    static func segment(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: unreserved) ?? value
    }

    /// Exactly what JavaScript's encodeURIComponent leaves alone, for a value the server compares as encoded text
    /// (the account header): an apostrophe in an email must stay as it is there, or the server reads another account.
    private static let component = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")

    static func encodeURIComponent(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: component) ?? value
    }
}

/// Talks to one Bookmarkio server as one signed-in account, with the session token as a Bearer header: the way the
/// desktop app's sync talks to it, so the same server serves the desktop, the web app and this app.
final class BookmarkioClient: @unchecked Sendable {
    let server: URL
    let email: String
    private let token: String
    /// No account: what a page's link opens is all it may reach.
    var isGuest: Bool { token.isEmpty }
    /// The same UUID every launch for one server and account: names its web storage and what it keeps on this device.
    let storeID: UUID
    let session: URLSession

    init(server: URL, email: String, token: String) {
        self.server = server
        self.email = email
        self.token = token
        let digest = Array(SHA256.hash(data: Data("\(server.absoluteString)|\(email.lowercased())".utf8)))
        storeID = UUID(uuid: (digest[0], digest[1], digest[2], digest[3], digest[4], digest[5], digest[6], digest[7],
                              digest[8], digest[9], digest[10], digest[11], digest[12], digest[13], digest[14], digest[15]))
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 30
        config.waitsForConnectivity = false
        config.httpCookieStorage = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        session = URLSession(configuration: config)
    }

    convenience init(_ session: StoredSession) {
        self.init(server: session.server, email: session.email, token: session.token)
    }

    /// The account the app is signed in to, for what runs outside its screens: the widget and shortcuts.
    static func signedIn() throws -> BookmarkioClient {
        guard let session = SessionStore.load() else { throw ServerError(status: 401, message: "Open Bookmarkio and sign in to your server first.") }
        return BookmarkioClient(session)
    }

    // MARK: Before signing in

    /// Finds the first address that answers as a Bookmarkio server.
    static func probe(_ input: String) async throws -> (URL, ServerInfo) {
        let candidates = ServerAddress.candidates(for: input)
        guard !candidates.isEmpty else { throw ServerError(status: 0, message: "Enter your server's address, like my-mac:4786 or 100.101.102.103:4786.") }
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 6
        let session = URLSession(configuration: config)
        var lastError: Error?
        for url in candidates {
            do {
                // The sync server describes itself here; a server from before accounts only answers /api/runtime.
                let (info, infoResponse) = try await session.data(from: url.appending(path: "v1/server"))
                if (infoResponse as? HTTPURLResponse)?.statusCode == 200, let server = try? JSONDecoder().decode(ServerInfo.self, from: info) {
                    return (url, server)
                }
                let (data, response) = try await session.data(from: url.appending(path: "api/runtime"))
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { continue }
                let runtime = try JSONDecoder().decode(ServerRuntime.self, from: data)
                if runtime.hosted { return (url, ServerInfo(name: nil, version: nil, registration: runtime.registrationOpen == false ? "closed" : "open", firstRun: nil, features: nil)) }
                throw ServerError(status: 0, message: "That's the Bookmarkio app without sync hosting turned on. On that computer, open Settings, Devices and turn on Host sync on this computer.")
            } catch let error as ServerError {
                throw error
            } catch {
                lastError = error
            }
        }
        if let url = lastError as? URLError, url.code == .notConnectedToInternet {
            throw ServerError(status: 0, message: "This device is offline.")
        }
        if candidates.allSatisfy({ $0.scheme == "https" }), let host = candidates.first?.host(), !ServerAddress.isLocal(host) {
            throw ServerError(status: 0, message: "Couldn't reach \(host) over HTTPS. A server on the internet needs HTTPS; on your home network or Tailscale, use its local or Tailscale address.")
        }
        throw ServerError(status: 0, message: "Couldn't reach a Bookmarkio server at \(input.trimmingCharacters(in: .whitespaces)). Check the address, and that this device is on the same network or tailnet.")
    }

    /// device names this sign-in in the server's list of devices, like "Ada's iPhone".
    static func signIn(server: URL, email: String, password: String, register: Bool, name: String? = nil, invite: String? = nil, device: String) async throws -> SignedIn {
        var body = ["email": email, "password": password, "device": device]
        if register, let name, !name.isEmpty { body["name"] = name }
        if register, let invite, !invite.isEmpty { body["invite"] = invite }
        let data = try await post(server, register ? "v1/register" : "v1/login", body)
        return try JSONDecoder().decode(SignedIn.self, from: data)
    }

    /// A request from before there is a session.
    static func post(_ server: URL, _ path: String, _ body: [String: String]) async throws -> Data {
        var request = URLRequest(url: server.appending(path: path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await URLSession.shared.data(for: request)
        try check(data, response)
        return data
    }

    // MARK: Signed in

    /// A request to the server with this account's session. path is the server path, already percent-encoded, like
    /// "/api/bookmarks/" + URLPath.segment(id): it goes on the wire as it is, so an id is decoded once by the server.
    func request(_ method: String, _ path: String, query: [URLQueryItem] = [], body: Data? = nil) -> URLRequest {
        var parts = URLComponents(url: server, resolvingAgainstBaseURL: false)!
        let base = parts.percentEncodedPath
        parts.percentEncodedPath = (base.hasSuffix("/") ? String(base.dropLast()) : base) + path
        if !query.isEmpty { parts.queryItems = query }
        var request = URLRequest(url: parts.url!)
        request.httpMethod = method
        authorize(&request)
        if method != "GET" {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body ?? Data("{}".utf8)
        }
        return request
    }

    func authorize(_ request: inout URLRequest) {
        guard !isGuest else { return }
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        // The server refuses a request meant for another account, so a token left over from an old sign-in can't write here.
        request.setValue(URLPath.encodeURIComponent(email), forHTTPHeaderField: "X-Bookmarkio-Account")
    }

    func get<T: Decodable>(_ path: String, query: [URLQueryItem] = [], as type: T.Type = T.self) async throws -> T {
        try await send("GET", path, query: query)
    }

    /// Runs on the caller's actor, so a [String: Any] body never crosses to another one.
    nonisolated(nonsending) func send<T: Decodable>(_ method: String, _ path: String, query: [URLQueryItem] = [], json: [String: Any]? = nil, as type: T.Type = T.self) async throws -> T {
        let body = try json.map { try JSONSerialization.data(withJSONObject: $0) }
        let (data, response) = try await session.data(for: request(method, path, query: query, body: body))
        try Self.check(data, response)
        return try JSONDecoder().decode(T.self, from: data.isEmpty ? Data("{}".utf8) : data)
    }

    nonisolated(nonsending) func perform(_ method: String, _ path: String, json: [String: Any]? = nil) async throws {
        let body = try json.map { try JSONSerialization.data(withJSONObject: $0) }
        let (data, response) = try await session.data(for: request(method, path, body: body))
        try Self.check(data, response)
    }

    /// Bytes of any address a post points at: on the server, on the web, or inline in a data: address.
    func data(for reference: String) async throws -> Data {
        if reference.hasPrefix("data:"), let comma = reference.firstIndex(of: ",") {
            let payload = String(reference[reference.index(after: comma)...])
            if reference[..<comma].hasSuffix(";base64"), let data = Data(base64Encoded: payload) { return data }
            return Data((payload.removingPercentEncoding ?? payload).utf8)
        }
        let (data, response) = try await session.data(for: request(for: reference))
        try Self.check(data, response)
        return data
    }

    /// The same bytes as a temporary file, which the caller removes: they never sit in memory.
    func file(for reference: String) async throws -> URL {
        let (file, response) = try await session.download(for: request(for: reference))
        try Self.check(Data(), response)
        return file
    }

    private func request(for reference: String) throws -> URLRequest {
        if reference.hasPrefix("/") { return request("GET", reference) }
        guard let url = URL(string: reference) else { throw ServerError(status: 0, message: "Unreadable address") }
        return URLRequest(url: url)
    }

    func signOut() async {
        _ = try? await session.data(for: request("POST", "/v1/logout"))
    }

    static func check(_ data: Data, _ response: URLResponse) throws {
        guard let http = response as? HTTPURLResponse else { return }
        guard !(200..<300).contains(http.statusCode) else { return }
        let message = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
        throw ServerError(status: http.statusCode, message: message ?? HTTPURLResponse.localizedString(forStatusCode: http.statusCode).capitalized)
    }
}
