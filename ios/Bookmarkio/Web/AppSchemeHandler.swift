import Foundation
import UniformTypeIdentifiers
import WebKit

/// Serves bookmarkio://app/ to the web views: the bundled pages from the app, and /api, /media, /v1, /p (a linked page's pictures) and /plugins.css
/// from the signed-in server with the session attached. The desktop UI's relative requests work unchanged, nothing
/// crosses origins, and the session token never enters JavaScript.
@MainActor
final class AppSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "bookmarkio"
    private let account: Account
    private var client: BookmarkioClient { account.client }
    private var store: DeviceStore { account.store }
    /// This web view's own connections. Its event stream stays open as long as the page and WebKit never stops it, so
    /// on the app's shared session each page left one of the few connections per server taken for good.
    private let session: URLSession
    private let root: URL
    private var running: [ObjectIdentifier: Task<Void, Never>] = [:]

    init(account: Account) {
        self.account = account
        session = URLSession(configuration: account.client.session.configuration, delegate: nil, delegateQueue: .main)
        root = Bundle.main.resourceURL!.appending(path: "Web", directoryHint: .isDirectory)
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url else { return task.didFailWithError(URLError(.badURL)) }
        let id = ObjectIdentifier(task)
        let path = url.path(percentEncoded: true)
        let forwarded = path.hasPrefix("/api/") || path.hasPrefix("/media/") || path.hasPrefix("/v1/") || path.hasPrefix("/p/") || path == "/plugins.css"
        running[id] = Task { [weak self] in
            guard let self else { return }
            if let kept = store.keptMedia(path) { self.serveKept(task, id: id, file: kept) }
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
        var headers = ["Content-Type": DeviceStore.mediaType(data.prefix(16)), "Accept-Ranges": "bytes"]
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
                // Some only the server can answer: its event stream, and a draft checking what the server has (ui/notes/save.ts).
                let fresh = incoming.value(forHTTPHeaderField: "Cache-Control") == "no-cache"
                // shortcut: a video plays in parts, which aren't kept; download it whole beside if people miss it offline after Remove Downloads.
                let keeps = !fresh && (path.hasPrefix("/api/") || path.hasPrefix("/media/") || path == "/plugins.css")
                let address = (path.removingPercentEncoding ?? path) + (query.map { "?" + $0 } ?? "")
                var answer = Data(), status = 0, kept: Data?
                let download = session.dataTask(with: request)
                await withTaskCancellationHandler {
                    await withCheckedContinuation { (ended: CheckedContinuation<Void, Never>) in
                        download.delegate = Pipe(
                            response: { [weak self] in
                                status = ($0 as? HTTPURLResponse)?.statusCode ?? 0
                                // A proxy whose server is gone answers for it: as unreachable as no answer at all.
                                if keeps, ServerError(status: status, message: "").isUnreachable { kept = self?.store.answer(for: address) }
                                if kept == nil, self?.live(id) == true { self?.start(task, $0) }
                            },
                            data: { [weak self] in
                                if keeps, status == 200 { answer.append($0) }
                                if kept == nil, self?.live(id) == true { task.didReceive($0) }
                            },
                            end: { [weak self] error in
                                defer { ended.resume() }
                                guard let self, live(id) else { return }
                                if error == nil, keeps, status == 200 { try? store.keep(answer: answer, for: address) }
                                if error != nil, status == 0, keeps { kept = store.answer(for: address) }
                                if let kept {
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
        if status == 401 { account.report(ServerError(status: 401, message: "")) }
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
