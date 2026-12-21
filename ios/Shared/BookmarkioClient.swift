import CryptoKit
import Foundation

struct ServerError: LocalizedError {
    let status: Int
    let message: String
    var errorDescription: String? { message }
    var signedOut: Bool { status == 401 }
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

    /// Where this account's library is kept on this device.
    var folder: URL {
        let folder = URL.applicationSupportDirectory.appending(path: storeID.uuidString)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }

    /// A copy kept on this device, so its screen shows at once and without a connection.
    func kept<T: Decodable>(_ name: String) -> T? {
        try? JSONDecoder().decode(T.self, from: Data(contentsOf: folder.appending(path: name + ".json")))
    }

    func keep(_ value: some Encodable, as name: String) {
        try? JSONEncoder().encode(value).write(to: folder.appending(path: name + ".json"), options: .atomic)
    }

    /// A server answer kept on this device under its address ("/api/bookmarks/<id>?view=detail", unencoded), for when
    /// the server can't be reached.
    func keptAnswer(for address: String) -> Data? {
        try? Data(contentsOf: answerFile(address))
    }

    func keepAnswer(_ data: Data, for address: String) {
        let file = answerFile(address)
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: file, options: .atomic)
    }

    private func answerFile(_ address: String) -> URL {
        folder.appending(path: "answers").appending(path: SHA256.hash(data: Data(address.utf8)).map { String(format: "%02x", $0) }.joined())
    }

    /// Where a server file ("/media/<SHA-256>": an image, a video) is kept on this device. Named by its contents, it
    /// never goes stale.
    private func mediaFile(_ reference: String) -> URL? {
        reference.wholeMatch(of: /\/media\/[0-9a-f]{64}/).map { folder.appending(path: String($0.output.dropFirst())) }
    }

    func keptMedia(_ reference: String) -> URL? {
        mediaFile(reference).flatMap { FileManager.default.fileExists(atPath: $0.path(percentEncoded: false)) ? $0 : nil }
    }

    /// A server file on this device, downloaded the first time; `metered` false waits for Wi-Fi. Nil for any other address.
    @discardableResult
    func keepMedia(_ reference: String, metered: Bool = true) async throws -> URL? {
        guard let file = mediaFile(reference) else { return nil }
        if FileManager.default.fileExists(atPath: file.path(percentEncoded: false)) { return file }
        var request = request("GET", reference)
        request.allowsExpensiveNetworkAccess = metered
        request.allowsConstrainedNetworkAccess = metered
        let (download, response) = try await session.download(for: request)
        try Self.check(Data(), response)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? FileManager.default.moveItem(at: download, to: file) // fails only when another download kept it meanwhile
        return file
    }

    /// Removes what this account kept on this device, when it signs out.
    func forget() {
        try? FileManager.default.removeItem(at: folder)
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
        var request = URLRequest(url: server.appending(path: register ? "v1/register" : "v1/login"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var body = ["email": email, "password": password, "device": device]
        if register, let name, !name.isEmpty { body["name"] = name }
        if register, let invite, !invite.isEmpty { body["invite"] = invite }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await URLSession.shared.data(for: request)
        try check(data, response)
        return try JSONDecoder().decode(SignedIn.self, from: data)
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

    /// Bytes of a server file (a saved image's /media/<hash>), or of any other address the post points at.
    func data(for reference: String) async throws -> Data {
        if reference.hasPrefix("data:"), let comma = reference.firstIndex(of: ",") {
            let payload = String(reference[reference.index(after: comma)...])
            if reference[..<comma].hasSuffix(";base64"), let data = Data(base64Encoded: payload) { return data }
            return Data((payload.removingPercentEncoding ?? payload).utf8)
        }
        if let file = try await keepMedia(reference) { return try Data(contentsOf: file) }
        let request: URLRequest
        if reference.hasPrefix("/") {
            request = self.request("GET", reference)
        } else if let url = URL(string: reference) {
            request = URLRequest(url: url)
        } else {
            throw ServerError(status: 0, message: "Unreadable address")
        }
        let (data, response) = try await session.data(for: request)
        try Self.check(data, response)
        return data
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
