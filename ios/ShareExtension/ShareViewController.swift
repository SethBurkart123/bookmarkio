import SwiftUI
import UIKit
import UniformTypeIdentifiers
import WidgetKit

/// "Bookmarkio" in the share sheet: saves the shared link or files to the signed-in server, with tags and a note if wanted.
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
        Task { await model.read() }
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
    let upload = Upload()

    init(context: NSExtensionContext?) {
        self.context = context
    }

    /// A shared link arrives as a URL, or inside shared text (many apps share "Title https://..."). A web link wins over
    /// the picture or file shared along with it, as from Safari.
    func read() async {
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
        var unread = false
        if link == nil {
            for provider in providers where provider.isFile {
                if let file = try? await provider.pickedFile() { upload.files.append(file) } else { unread = true }
            }
        }
        if link == nil, upload.files.isEmpty, !unread {
            for provider in providers where provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                if let text = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String,
                   let found = NSDataDetector.links(in: text).first {
                    link = found
                    break
                }
            }
        }
        if let title, let link, title.contains(link.absoluteString) { self.title = nil }
        state = unread ? .failed("Some of what was shared couldn't be read.")
            : link == nil && upload.files.isEmpty ? .failed("There's nothing here Bookmarkio can save.") : .ready
    }

    var canSave: Bool { session != nil && (link != nil || !upload.files.isEmpty) }

    func save() {
        guard let session, canSave, state != .saving, state != .saved else { return }
        state = .saving
        let client = BookmarkioClient(session)
        Task {
            if let link {
                do { try await client.addBookmark(link, tags: tags, note: note) } catch {
                    state = .failed(explain(error, server: session.server))
                    return
                }
            } else {
                let stopped = await upload.send(with: client, tags: tags, note: note) { _ in }
                if !upload.files.isEmpty {
                    state = .failed(stopped.map { explain($0, server: session.server) } ?? "Save again to retry what's left.")
                    return
                }
            }
            state = .saved
            WidgetCenter.shared.reloadAllTimelines()
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            try? await Task.sleep(for: .milliseconds(700))
            context?.completeRequest(returningItems: nil, completionHandler: nil)
        }
    }

    private func explain(_ error: Error, server: URL) -> String {
        if (error as? ServerError)?.signedOut == true { return "Your session ended. Open Bookmarkio and sign in again." }
        guard let error = error as? URLError else { return error.localizedDescription }
        if error.code == .notConnectedToInternet { return "This \(UIDevice.current.model) is offline." }
        return "Couldn't reach \(ServerAddress.display(server)). Check that this \(UIDevice.current.model) is on the same network or tailnet."
    }

    func cancel() {
        upload.clear()
        context?.cancelRequest(withError: CocoaError(.userCancelled))
    }
}

private extension NSItemProvider {
    /// A picture, movie or document, as opposed to the link or text an app shares.
    var isFile: Bool {
        func has(_ type: UTType) -> Bool { hasItemConformingToTypeIdentifier(type.identifier) }
        return has(.fileURL) || has(.image) || has(.movie) || has(.pdf) || (has(.data) && !has(.text) && !has(.url))
    }

    func pickedFile() async throws -> PickedFile {
        try await withCheckedThrowingContinuation { done in
            _ = loadTransferable(type: PickedFile.self) { done.resume(with: $0) }
        }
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
                    UploadSection(upload: model.upload)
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
                    default: Button("Save", action: model.save).disabled(!model.canSave)
                    }
                }
            }
            .animation(.snappy, value: model.state)
        }
    }
}
