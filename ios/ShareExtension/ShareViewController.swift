import SwiftUI
import UIKit
import UniformTypeIdentifiers
import WidgetKit

/// "Bookmarkio" in the share sheet: saves the shared link to the signed-in server, with tags and a note if wanted.
final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        let model = ShareModel(context: extensionContext)
        let host = UIHostingController(rootView: ShareView(model: model).tint(Color(red: 37 / 255, green: 99 / 255, blue: 235 / 255)))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
        Task { await model.readSharedLink() }
    }
}

@MainActor @Observable
final class ShareModel {
    enum State: Equatable { case reading, ready, saving, saved, failed(String) }

    @ObservationIgnored private weak var context: NSExtensionContext?
    let session = SessionStore.load()
    var state: State = .reading
    var link: URL?
    var title: String?
    var tags = ""
    var note = ""

    init(context: NSExtensionContext?) {
        self.context = context
    }

    /// A shared link arrives as a URL, or inside shared text (many apps share "Title https://...").
    func readSharedLink() async {
        let providers = (context?.inputItems as? [NSExtensionItem] ?? []).flatMap { item -> [NSItemProvider] in
            if title == nil, let text = item.attributedContentText?.string, !text.isEmpty { title = text }
            return item.attachments ?? []
        }
        for provider in providers where provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
            if let url = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL, ["http", "https"].contains(url.scheme) {
                link = url
                break
            }
        }
        if link == nil {
            for provider in providers where provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                if let text = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String,
                   let found = NSDataDetector.links(in: text).first {
                    link = found
                    break
                }
            }
        }
        if let title, let link, title.contains(link.absoluteString) { self.title = nil }
        state = link == nil ? .failed("There's no web link in what was shared.") : .ready
    }

    func save() {
        guard let session, let link, state != .saving, state != .saved else { return }
        state = .saving
        let client = BookmarkioClient(session)
        var body: [String: Any] = ["url": link.absoluteString]
        let tagList = tags.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        if !tagList.isEmpty { body["tags"] = tagList }
        if !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { body["note"] = note }
        Task { [body] in
            do {
                try await client.addBookmark(body)
                state = .saved
                WidgetCenter.shared.reloadAllTimelines()
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                try? await Task.sleep(for: .milliseconds(700))
                context?.completeRequest(returningItems: nil, completionHandler: nil)
            } catch let error as ServerError where error.signedOut {
                state = .failed("Your session ended. Open Bookmarkio and sign in again.")
            } catch let error as URLError {
                state = .failed(error.code == .notConnectedToInternet ? "This \(UIDevice.current.model) is offline." : "Couldn't reach \(ServerAddress.display(session.server)). Check that this \(UIDevice.current.model) is on the same network or tailnet.")
            } catch {
                state = .failed(error.localizedDescription)
            }
        }
    }

    func cancel() {
        context?.cancelRequest(withError: CocoaError(.userCancelled))
    }
}

private extension NSDataDetector {
    static func links(in text: String) -> [URL] {
        guard let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else { return [] }
        return detector.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap(\.url).filter { ["http", "https"].contains($0.scheme) }
    }
}

struct ShareView: View {
    @Bindable var model: ShareModel

    var body: some View {
        NavigationStack {
            Form {
                if model.session == nil {
                    Section {
                        Label("Open Bookmarkio and connect to your server first.", systemImage: "exclamationmark.circle")
                    }
                } else {
                    Section {
                        if let link = model.link {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(model.title ?? link.host() ?? link.absoluteString)
                                    .font(.custom("Inter-SemiBold", size: 17, relativeTo: .body))
                                    .lineLimit(3)
                                Text(link.absoluteString)
                                    .font(.custom("Inter-Regular", size: 13, relativeTo: .footnote))
                                    .foregroundStyle(.secondary)
                                    .lineLimit(2)
                                    .truncationMode(.middle)
                            }
                            .padding(.vertical, 2)
                        } else if model.state == .reading {
                            ProgressView()
                        }
                    } footer: {
                        if case let .failed(message) = model.state { Text(message).foregroundStyle(.red) }
                        else if let session = model.session { Text("Saves to \(ServerAddress.display(session.server)) as \(session.email).") }
                    }
                    Section("Tags") {
                        TextField("Comma separated", text: $model.tags).textInputAutocapitalization(.never)
                    }
                    Section("Note") {
                        TextField("Optional", text: $model.note, axis: .vertical).lineLimit(2...6)
                    }
                }
            }
            .font(.custom("Inter-Regular", size: 17, relativeTo: .body))
            .navigationTitle("Save to Bookmarkio")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: model.cancel) }
                ToolbarItem(placement: .confirmationAction) {
                    switch model.state {
                    case .saving: ProgressView()
                    case .saved: Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).transition(.scale)
                    default: Button("Save", action: model.save).disabled(model.session == nil || model.link == nil)
                    }
                }
            }
            .animation(.snappy, value: model.state)
        }
    }
}
