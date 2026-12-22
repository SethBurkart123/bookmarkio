import CryptoKit
import Foundation
import UniformTypeIdentifiers

/// What one account keeps on this device: its library, the server's answers and files. Once the account signs out
/// nothing more is written, so a request still on its way leaves nothing behind.
final class DeviceStore: @unchecked Sendable {
    private let client: BookmarkioClient
    private let folder: URL
    private let lock = NSLock()
    private var forgotten = false

    init(client: BookmarkioClient) {
        self.client = client
        // A guest's lasts only as long as its page is open.
        folder = client.isGuest ? URL.temporaryDirectory.appending(path: UUID().uuidString) : URL.applicationSupportDirectory.appending(path: client.storeID.uuidString)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        // The server has all of it: no reason to fill the owner's iCloud backup with videos.
        var values = URLResourceValues(), kept = folder
        values.isExcludedFromBackup = true
        try? kept.setResourceValues(values)
    }

    private func write(_ path: String, _ save: (URL) throws -> Void) throws {
        lock.lock()
        defer { lock.unlock() }
        guard !forgotten else { throw CancellationError() }
        let file = folder.appending(path: path)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try save(file)
    }

    /// Takes everything off this device, but for one value. Moved aside first, so signing in again can start keeping things at once.
    func forget(except value: String? = nil) {
        lock.lock()
        defer { lock.unlock() }
        forgotten = true
        let going = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try? FileManager.default.createDirectory(at: going, withIntermediateDirectories: true)
        for item in (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? [] where item.lastPathComponent != value.map({ $0 + ".json" }) {
            try? FileManager.default.moveItem(at: item, to: going.appending(path: item.lastPathComponent))
        }
        Task.detached(priority: .utility) { try? FileManager.default.removeItem(at: going) }
    }

    // MARK: Values (the library, the page tree, the filters)

    func value<T: Decodable>(_ name: String) -> T? {
        try? JSONDecoder().decode(T.self, from: Data(contentsOf: folder.appending(path: name + ".json")))
    }

    func keep(_ value: some Encodable, as name: String) {
        try? write(name + ".json") { try JSONEncoder().encode(value).write(to: $0, options: .atomic) }
    }

    // MARK: Answers the web views got

    /// The server's last answer at this address ("/api/bookmarks/<id>?view=detail", unencoded), for when it can't be reached.
    func answer(for address: String) -> Data? {
        try? Data(contentsOf: folder.appending(path: Self.answerPath(address)))
    }

    /// A file goes with the other files, where `keptMedia` finds it.
    func keep(answer data: Data, for address: String) throws {
        try write(Self.isMedia(address) ? String(address.dropFirst()) : Self.answerPath(address)) { try data.write(to: $0, options: .atomic) }
    }

    private static func answerPath(_ address: String) -> String {
        "answers/" + SHA256.hash(data: Data(address.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    // MARK: Files (images, videos), named by their contents, so they never go stale

    private static func isMedia(_ reference: String) -> Bool { reference.wholeMatch(of: /\/media\/[0-9a-f]{64}/) != nil }

    /// The file behind "/media/<SHA-256>", if it is here.
    func keptMedia(_ reference: String) -> URL? {
        guard Self.isMedia(reference) else { return nil }
        let file = folder.appending(path: String(reference.dropFirst()))
        return FileManager.default.fileExists(atPath: file.path(percentEncoded: false)) ? file : nil
    }

    /// The file behind "/media/<SHA-256>", downloaded the first time; `metered` false waits for Wi-Fi. Nil for any other address.
    @discardableResult
    func media(_ reference: String, metered: Bool = true) async throws -> URL? {
        guard Self.isMedia(reference) else { return nil }
        if let kept = keptMedia(reference) { return kept }
        var request = client.request("GET", reference)
        request.allowsExpensiveNetworkAccess = metered
        request.allowsConstrainedNetworkAccess = metered
        let (download, response) = try await client.session.download(for: request)
        try BookmarkioClient.check(Data(), response)
        // Another download may have kept it meanwhile: the same bytes.
        if keptMedia(reference) == nil { try write(String(reference.dropFirst())) { try FileManager.default.moveItem(at: download, to: $0) } }
        return keptMedia(reference)
    }

    /// Bytes of the downloaded files.
    func mediaSize() -> Int {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder.appending(path: "media"), includingPropertiesForKeys: [.fileSizeKey])) ?? []
        return files.reduce(0) { $0 + ((try? $1.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) }
    }

    /// Frees their space. The library keeps each post marked as downloaded, so they don't come back until the post changes.
    func removeMedia() {
        lock.lock()
        defer { lock.unlock() }
        try? FileManager.default.removeItem(at: folder.appending(path: "media"))
    }

    /// Bytes of a saved file, of any other address a post points at, or inline in a data: address.
    func data(for reference: String) async throws -> Data {
        if let file = try await media(reference) { return try Data(contentsOf: file) }
        return try await client.data(for: reference)
    }

    /// A saved file under its own name, or one with its extension: Quick Look tells its kind by that.
    func document(_ reference: String, name: String? = nil) async throws -> URL {
        guard let file = try await media(reference) else { throw ServerError(status: 404, message: "That file isn't saved on your server.") }
        let folder = URL.temporaryDirectory.appending(path: String(file.lastPathComponent.prefix(12)))
        // The name is someone's upload: it must stay one file inside the folder.
        var named = name.map { $0.replacing("/", with: ":") } ?? ""
        if named.isEmpty || named.hasPrefix(".") {
            let head = try FileHandle(forReadingFrom: file).read(upToCount: 16) ?? Data()
            let type = UTType(mimeType: Self.mediaType(head)) ?? .data
            named = folder.lastPathComponent + "." + (type.preferredFilenameExtension ?? "data")
        }
        let copy = folder.appending(path: named)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? FileManager.default.removeItem(at: copy)
        try FileManager.default.linkItem(at: file, to: copy)
        return copy
    }

    /// What a file is from its first bytes, as the server tells it (sync-server/blobs.ts, mediaType).
    static func mediaType(_ head: Data) -> String {
        let text = String(data: head, encoding: .isoLatin1) ?? ""
        if head.starts(with: [0x89, 0x50, 0x4e, 0x47]) { return "image/png" }
        if head.starts(with: [0xff, 0xd8, 0xff]) { return "image/jpeg" }
        if text.hasPrefix("GIF8") { return "image/gif" }
        if text.hasPrefix("RIFF"), text.dropFirst(8).hasPrefix("WEBP") { return "image/webp" }
        if text.hasPrefix("%PDF-") { return "application/pdf" }
        if text.dropFirst(4).hasPrefix("ftyp") { return ["avif", "avis"].contains(text.dropFirst(8).prefix(4)) ? "image/avif" : "video/mp4" }
        if head.starts(with: [0x1a, 0x45, 0xdf, 0xa3]) { return "video/webm" }
        if text.hasPrefix("OggS") { return "audio/ogg" }
        return "application/octet-stream"
    }
}
