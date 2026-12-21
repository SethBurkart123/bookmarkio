import Foundation
import UniformTypeIdentifiers
import WebKit

/// Serves bookmarkio://app/ to the web views: the bundled pages from the app, and /api, /media, /v1 and /plugins.css
/// from the signed-in server with the session attached. The desktop UI's relative requests work unchanged, nothing
/// crosses origins, and the session token never enters JavaScript.
@MainActor
final class AppSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "bookmarkio"
    private let client: BookmarkioClient
    /// This web view's own connections. Its event stream stays open as long as the page and WebKit never stops it, so
    /// on the app's shared session each page left one of the few connections per server taken for good.
    private let session: URLSession
    private let root: URL
    private var running: [ObjectIdentifier: Task<Void, Never>] = [:]

    init(client: BookmarkioClient) {
        self.client = client
        session = URLSession(configuration: client.session.configuration, delegate: nil, delegateQueue: .main)
        root = Bundle.main.resourceURL!.appending(path: "Web", directoryHint: .isDirectory)
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url else { return task.didFailWithError(URLError(.badURL)) }
        let id = ObjectIdentifier(task)
        let path = url.path(percentEncoded: true)
        let forwarded = path.hasPrefix("/api/") || path.hasPrefix("/media/") || path.hasPrefix("/v1/") || path == "/plugins.css"
        running[id] = Task { [weak self] in
            guard let self else { return }
            if let kept = client.keptMedia(path) { self.serveKept(task, id: id, file: kept) }
            else if forwarded { await self.forward(task, id: id, path: path, query: url.query(percentEncoded: true)) }
            else { self.serveFile(task, id: id, path: path) }
            self.running[id] = nil
        }
    }

    /// Ends every request of this web view, when its page goes; none of them is answered after.
    func close() {
        for task in running.values { task.cancel() }
        running.removeAll()
        session.invalidateAndCancel()
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        let id = ObjectIdentifier(task)
        running[id]?.cancel()
        running[id] = nil
    }

    /// True while WebKit still wants the task; answering a stopped task raises an exception.
    private func live(_ id: ObjectIdentifier) -> Bool { running[id] != nil && !Task.isCancelled }

    private func serveFile(_ task: any WKURLSchemeTask, id: ObjectIdentifier, path: String) {
        let relative = path == "/" || path.isEmpty ? "index.html" : String(path.dropFirst()).removingPercentEncoding ?? ""
        let file = root.appending(path: relative).standardizedFileURL
        guard file.path.hasPrefix(root.standardizedFileURL.path), let data = try? Data(contentsOf: file) else {
            return respond(task, id: id, status: 404, headers: ["Content-Type": "text/plain"], body: Data("Not found".utf8))
        }
        let type = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        respond(task, id: id, status: 200, headers: ["Content-Type": type, "Cache-Control": "no-cache"], body: data)
    }

    /// A server file kept on this device, answered as the server would: its type from its first bytes, and only the
    /// part asked for when WebKit asks for one (a video does, to play and to seek).
    private func serveKept(_ task: any WKURLSchemeTask, id: ObjectIdentifier, file: URL) {
        guard let data = try? Data(contentsOf: file, options: .alwaysMapped) else {
            return respond(task, id: id, status: 404, headers: [:], body: Data())
        }
        var headers = ["Content-Type": Self.mediaType(data.prefix(16)), "Accept-Ranges": "bytes"]
        var part = data.indices, status = 200
        if let asked = task.request.value(forHTTPHeaderField: "Range")?.wholeMatch(of: /bytes=(\d*)-(\d*)/) {
            let start = Int(asked.1) ?? max(0, data.count - (Int(asked.2) ?? 0))
            let last = asked.1.isEmpty ? nil : Int(asked.2)
            // At most 8 MB an answer: WebKit asks again for the rest, and a long video isn't sent whole at once.
            let end = min(last.map { $0 + 1 } ?? data.count, data.count, start + (8 << 20))
            guard start < end else {
                return respond(task, id: id, status: 416, headers: ["Content-Range": "bytes */\(data.count)"], body: Data())
            }
            part = start..<end
            status = 206
            headers["Content-Range"] = "bytes \(start)-\(end - 1)/\(data.count)"
        }
        headers["Content-Length"] = String(part.count)
        respond(task, id: id, status: status, headers: headers, body: data[part])
    }

    /// What a file is from its first bytes, as the server tells it (sync-server/blobs.ts, mediaType).
    private static func mediaType(_ head: Data) -> String {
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

    private func forward(_ task: any WKURLSchemeTask, id: ObjectIdentifier, path: String, query: String?) async {
        let incoming = task.request
        var request = client.request(incoming.httpMethod ?? "GET", path)
        if let query, var parts = request.url.flatMap({ URLComponents(url: $0, resolvingAgainstBaseURL: false) }) {
            parts.percentEncodedQuery = query
            request.url = parts.url
        }
        for name in ["Content-Type", "Accept", "Range", "If-None-Match"] {
            if let value = incoming.value(forHTTPHeaderField: name) { request.setValue(value, forHTTPHeaderField: name) }
        }
        request.httpBody = incoming.httpBody ?? incoming.httpBodyStream.map(Self.read)
        if request.httpMethod == "GET" { request.httpBody = nil }

        do {
            if request.httpMethod == "GET" {
                if path == "/api/events" { request.timeoutInterval = .infinity }
                // Answers from the server are kept, and the last one stands in when the server can't be reached: what
                // was opened once opens offline, and the library downloads every post ahead (Library.prefetch).
                let keeps = (path.hasPrefix("/api/") && path != "/api/events") || path == "/plugins.css"
                let address = (path.removingPercentEncoding ?? path) + (query.map { "?" + $0 } ?? "")
                var answer = Data(), status = 0
                let download = session.dataTask(with: request)
                await withTaskCancellationHandler {
                    await withCheckedContinuation { (ended: CheckedContinuation<Void, Never>) in
                        download.delegate = Pipe(
                            response: { [weak self] in
                                status = ($0 as? HTTPURLResponse)?.statusCode ?? 0
                                if self?.live(id) == true { self?.start(task, $0) }
                            },
                            data: { [weak self] in
                                if keeps { answer.append($0) }
                                if self?.live(id) == true { task.didReceive($0) }
                            },
                            end: { [weak self] error in
                                defer { ended.resume() }
                                guard let self, live(id) else { return }
                                if error == nil, keeps, status == 200 { client.keepAnswer(answer, for: address) }
                                if error != nil, status == 0, keeps, let kept = client.keptAnswer(for: address) {
                                    respond(task, id: id, status: 200, headers: ["Content-Type": path == "/plugins.css" ? "text/css" : "application/json"], body: kept)
                                } else if let error { task.didFailWithError(error) } else { task.didFinish() }
                            })
                        download.resume()
                    }
                } onCancel: { download.cancel() }
            } else {
                let (data, response) = try await session.data(for: request)
                guard live(id) else { return }
                start(task, response)
                task.didReceive(data)
                task.didFinish()
            }
        } catch {
            guard live(id) else { return }
            task.didFailWithError(error)
        }
    }

    private func start(_ task: any WKURLSchemeTask, _ response: URLResponse) {
        let http = response as? HTTPURLResponse
        var headers: [String: String] = [:]
        for (key, value) in http?.allHeaderFields ?? [:] {
            guard let key = key as? String, let value = value as? String else { continue }
            // WebKit would refuse cookies on this scheme anyway; the session is ours to send.
            if key.lowercased() == "set-cookie" { continue }
            headers[key] = value
        }
        let status = http?.statusCode ?? 200
        if status == 401 { NotificationCenter.default.post(name: .bookmarkioSignedOut, object: nil) }
        let out = HTTPURLResponse(url: task.request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        task.didReceive(out)
    }

    private func respond(_ task: any WKURLSchemeTask, id: ObjectIdentifier, status: Int, headers: [String: String], body: Data) {
        guard running[id] != nil else { return }
        task.didReceive(HTTPURLResponse(url: task.request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!)
        task.didReceive(body)
        task.didFinish()
    }

    private nonisolated static func read(_ stream: InputStream) -> Data {
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 64 * 1024)
        while stream.hasBytesAvailable {
            let n = stream.read(&buffer, maxLength: buffer.count)
            if n <= 0 { break }
            data.append(buffer, count: n)
        }
        return data
    }
}

/// Hands a response to WebKit piece by piece as it arrives: the event stream line by line, a video from its first
/// bytes. Its session calls it on the main queue.
private final class Pipe: NSObject, URLSessionDataDelegate {
    let response: @MainActor (URLResponse) -> Void
    let data: @MainActor (Data) -> Void
    let end: @MainActor (Error?) -> Void

    init(response: @escaping @MainActor (URLResponse) -> Void, data: @escaping @MainActor (Data) -> Void, end: @escaping @MainActor (Error?) -> Void) {
        self.response = response
        self.data = data
        self.end = end
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        MainActor.assumeIsolated { self.response(response) }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        MainActor.assumeIsolated { self.data(data) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        MainActor.assumeIsolated { self.end(error) }
    }
}

extension Notification.Name {
    /// The server refused this account's session from inside a web view.
    static let bookmarkioSignedOut = Notification.Name("bookmarkioSignedOut")
}
