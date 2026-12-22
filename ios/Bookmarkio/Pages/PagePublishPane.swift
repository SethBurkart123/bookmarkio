import SwiftUI

/// A read-only copy of the page on the web, which only its owner can put up or take down.
struct PagePublish: View {
    let pageID: String
    let title: String
    @State private var share: Publication?
    @State private var loaded = false
    @State private var busy = false
    @State private var slug = ""
    @Environment(Account.self) private var account

    private var link: URL? {
        guard let share else { return nil }
        return URL(string: share.url, relativeTo: account.client.server)?.absoluteURL
    }

    var body: some View {
        Form {
            Section {
                Toggle(isOn: Binding(get: { share != nil }, set: { _ in share.map(unpublish) ?? publish() })) {
                    Label("Publish to the web", systemImage: "globe")
                }
                .disabled(!loaded || busy)
            } footer: {
                Text(share == nil ? "Anyone with the link can read the page and the pages inside it. They can't edit it." : "Anyone with this link can read it. Turn it off to take it down.").bookmarkioFont(.footnote)
            }
            if let share, let link {
                Section("Link") {
                    Text(link.absoluteString).bookmarkioFont(.subheadline).foregroundStyle(.secondary).textSelection(.enabled)
                    ShareLink(item: link) { Label("Share Link", systemImage: "square.and.arrow.up") }
                    Button("Copy Link", systemImage: "link") { UIPasteboard.general.url = link }
                }
                Section {
                    TextField("Custom address", text: $slug)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .onSubmit { update(share, ["slug": slug]) }
                    Toggle("Include notes on posts", isOn: Binding(get: { share.includeNotes }, set: { update(share, ["includeNotes": $0]) }))
                } footer: {
                    Text("A custom address is letters, numbers and hyphens, like my-reading-list.").bookmarkioFont(.footnote)
                }
                .disabled(busy)
            }
        }
        .rows()
        .task { await load() }
    }

    private func load() async {
        do {
            share = try await account.client.publications().first { $0.kind == "page" && $0.targetId == pageID }
            slug = share?.slug ?? ""
            loaded = true
        } catch { account.report(error) }
    }

    private func publish() {
        change {
            let made = try await account.client.publish(pageID: pageID, title: Self.publicationTitle(title))
            UINotificationFeedbackGenerator().notificationOccurred(.success)
            return made
        }
    }

    private func unpublish(_ current: Publication) {
        change {
            try await account.client.unpublish(id: current.id)
            return nil
        }
    }

    private func update(_ current: Publication, _ fields: [String: Any]) {
        change { try await account.client.updatePublication(id: current.id, fields) }
    }

    /// Runs one change at a time and shows how the page is published after it.
    private func change(_ run: @escaping @MainActor () async throws -> Publication?) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do { share = try await run() } catch { account.report(error) }
            slug = share?.slug ?? ""
        }
    }

    /// The server keeps a published page's title to 256 UTF-16 units (a page's own title can run to 500), so a long one is cut.
    static func publicationTitle(_ title: String) -> String {
        var cut = title
        while cut.utf16.count > 256 { cut.removeLast() }
        return cut
    }
}
