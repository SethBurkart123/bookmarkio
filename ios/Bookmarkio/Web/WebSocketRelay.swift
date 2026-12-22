import Foundation
import WebKit

/// Live page editing runs over a WebSocket per page (/v1/collab/<page>, the y-websocket protocol). A page in a web view
/// can't open that socket itself: WebKit sends WebSockets past the app's URL scheme, and a browser socket can't carry the
/// session header. So the page's WebSocket is a stand-in (ios/web/bridge.ts) and this opens the real one natively,
/// with the session, and passes frames both ways.
@MainActor
final class WebSocketRelay: NSObject {
    private let account: Account
    weak var web: WKWebView?
    private var sockets: [Int: URLSessionWebSocketTask] = [:]
    private lazy var session = URLSession(configuration: .default, delegate: self, delegateQueue: .main)

    init(account: Account) {
        self.account = account
    }

    func handle(_ message: [String: Any]) {
        guard let id = message["id"] as? Int else { return }
        switch message["type"] as? String {
        case "ws-open":
            guard let path = message["path"] as? String, path.hasPrefix("/v1/collab/") || path.hasPrefix("/api/collab/") else {
                return emit(id, "close", ["code": 1008, "reason": "Not a page"])
            }
            connect(id, path: path)
        case "ws-send":
            guard let socket = sockets[id], let payload = message["data"] as? String else { return }
            let frame: URLSessionWebSocketTask.Message = (message["binary"] as? Bool ?? true)
                ? .data(Data(base64Encoded: payload) ?? Data())
                : .string(payload)
            socket.send(frame) { [weak self] error in
                guard let error else { return }
                Task { @MainActor in self?.fail(id, socket, error) }
            }
        case "ws-close":
            let code = URLSessionWebSocketTask.CloseCode(rawValue: message["code"] as? Int ?? 1000) ?? .normalClosure
            sockets.removeValue(forKey: id)?.cancel(with: code, reason: nil)
        default:
            break
        }
    }

    /// Closes every socket: the page that opened them is gone, and one loaded again numbers its own from 1.
    func dropAll() {
        for socket in sockets.values { socket.cancel(with: .goingAway, reason: nil) }
        sockets.removeAll()
    }

    /// The web view goes too.
    func closeAll() {
        dropAll()
        session.invalidateAndCancel()
    }

    private func connect(_ id: Int, path: String) {
        var parts = URLComponents(url: account.client.server, resolvingAgainstBaseURL: false)!
        parts.scheme = parts.scheme == "https" ? "wss" : "ws"
        let pathAndQuery = path.split(separator: "?", maxSplits: 1).map(String.init)
        parts.percentEncodedPath = (parts.percentEncodedPath.hasSuffix("/") ? String(parts.percentEncodedPath.dropLast()) : parts.percentEncodedPath) + pathAndQuery[0]
        parts.percentEncodedQuery = pathAndQuery.count > 1 ? pathAndQuery[1] : nil
        guard let url = parts.url else { return emit(id, "close", ["code": 1008, "reason": "Bad address"]) }
        var request = URLRequest(url: url)
        account.client.authorize(&request)
        let socket = session.webSocketTask(with: request)
        socket.taskDescription = String(id)
        socket.maximumMessageSize = 16 * 1024 * 1024
        sockets[id] = socket
        socket.resume()
        receive(id, socket)
    }

    private func receive(_ id: Int, _ socket: URLSessionWebSocketTask) {
        socket.receive { [weak self] result in
            Task { @MainActor in
                guard let self, self.owns(id, socket) else { return }
                switch result {
                case let .success(.data(data)):
                    self.emit(id, "message", ["binary": true, "data": data.base64EncodedString()])
                    self.receive(id, socket)
                case let .success(.string(text)):
                    self.emit(id, "message", ["binary": false, "data": text])
                    self.receive(id, socket)
                case .success:
                    self.receive(id, socket)
                case let .failure(error):
                    self.fail(id, socket, error)
                }
            }
        }
    }

    /// Whether this socket is still the page's: a number is used again after its page is loaded again.
    private func owns(_ id: Int, _ socket: URLSessionWebSocketTask) -> Bool { sockets[id] === socket }

    private func fail(_ id: Int, _ socket: URLSessionWebSocketTask, _ error: Error) {
        guard owns(id, socket) else { return }
        sockets[id] = nil
        let code = socket.closeCode == .invalid ? 1006 : socket.closeCode.rawValue
        let reason = socket.closeReason.flatMap { String(data: $0, encoding: .utf8) } ?? error.localizedDescription
        emit(id, "close", ["code": code, "reason": reason])
    }

    private func emit(_ id: Int, _ event: String, _ detail: [String: Any] = [:]) {
        // 4401: the server ended this session (docs/sync-server.md); the app goes back to sign-in as for any 401.
        if event == "close", detail["code"] as? Int == 4401 { account.report(ServerError(status: 401, message: "")) }
        web?.callAsyncJavaScript("window.bookmarkio?.socket?.(id, event, detail)", arguments: ["id": id, "event": event, "detail": detail], in: nil, in: .page, completionHandler: nil)
    }
}

extension WebSocketRelay: URLSessionWebSocketDelegate {
    nonisolated func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        guard let id = webSocketTask.taskDescription.flatMap(Int.init) else { return }
        MainActor.assumeIsolated { if owns(id, webSocketTask) { emit(id, "open") } }
    }

    nonisolated func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        guard let id = webSocketTask.taskDescription.flatMap(Int.init) else { return }
        MainActor.assumeIsolated {
            guard owns(id, webSocketTask) else { return }
            sockets[id] = nil
            emit(id, "close", ["code": closeCode.rawValue, "reason": reason.flatMap { String(data: $0, encoding: .utf8) } ?? ""])
        }
    }
}
