import SwiftUI

/// Sharing a page the way Notion lays it out: Share invites people on this server to edit, comment or view;
/// Publish puts a read-only copy on the web at a link anyone can open.
struct PageShareSheet: View {
    let pageID: String
    let title: String
    @State private var pane = Pane.share
    @Environment(\.dismiss) private var dismiss

    enum Pane { case share, publish }

    var body: some View {
        NavigationStack {
            Group {
                switch pane {
                case .share: PageMembers(pageID: pageID)
                case .publish: PagePublish(pageID: pageID, title: title)
                }
            }
            .safeAreaInset(edge: .top) {
                Picker("Share", selection: $pane) {
                    Text("Share").tag(Pane.share)
                    Text("Publish").tag(Pane.publish)
                }
                .pickerStyle(.segmented)
                .padding(.horizontal)
                .padding(.bottom, 8)
            }
            .navigationTitle(title.isEmpty ? "Untitled" : title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}

private struct PageMembers: View {
    struct Member: Decodable, Identifiable { let id: String; let email: String; let name: String; let color: String; let role: String }

    let pageID: String
    @State private var members: [Member] = []
    @State private var unsupported = false
    @State private var email = ""
    @State private var role = "edit"
    @State private var adding = false
    @Environment(AppModel.self) private var model
    @Environment(\.client) private var client

    private static let roles = [("edit", "Can edit"), ("comment", "Can comment"), ("view", "Can view")]

    var body: some View {
        Form {
            if unsupported {
                Section {
                    Label("Your server doesn't share pages with people yet. Update it to the version with accounts and live editing, then share from here.", systemImage: "info.circle")
                        .foregroundStyle(.secondary)
                }
            } else {
                Section {
                    TextField("Email of someone on this server", text: $email)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .onSubmit(add)
                    Picker("Access", selection: $role) {
                        ForEach(Self.roles, id: \.0) { Text($0.1).tag($0.0) }
                    }
                    Button(action: add) {
                        if adding { ProgressView() } else { Text("Invite") }
                    }
                    .disabled(!email.contains("@") || adding)
                } footer: {
                    Text("They see it under Shared with You and edit it with you live, each with their own caret.")
                }
                if !members.isEmpty {
                    Section("People with access") {
                        ForEach(members) { member in
                            HStack(spacing: 12) {
                                PersonAvatar(name: member.name, color: member.color, size: 30)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(member.name).bookmarkioFont(.body, weight: .medium)
                                    Text(member.email).bookmarkioFont(.footnote).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Text(Self.roles.first { $0.0 == member.role }?.1 ?? member.role).bookmarkioFont(.footnote).foregroundStyle(.secondary)
                            }
                            .swipeActions { Button("Remove", role: .destructive) { remove(member) } }
                        }
                    }
                }
            }
        }
        .bookmarkioFont(.body)
        .task { await load() }
    }

    private var path: String { "/v1/pages/\(BookmarkActions.escape(pageID))/members" }

    private func load() async {
        guard let client else { return }
        do { members = try await client.get(path) } catch let error as ServerError where error.status == 404 { unsupported = true } catch { model.report(error) }
    }

    private func add() {
        guard let client, email.contains("@") else { return }
        adding = true
        Task {
            defer { adding = false }
            do {
                try await client.perform("POST", path, json: ["email": email.trimmingCharacters(in: .whitespaces), "role": role])
                email = ""
                await load()
            } catch { model.report(error) }
        }
    }

    private func remove(_ member: Member) {
        guard let client else { return }
        members.removeAll { $0.id == member.id }
        Task { do { try await client.perform("DELETE", "\(path)/\(member.id)") } catch { model.report(error); await load() } }
    }
}

private struct PagePublish: View {
    struct Share: Decodable, Identifiable { let id: String; let kind: String; let targetId: String; var title: String; var slug: String; var includeNotes: Bool; let url: String }

    let pageID: String
    let title: String
    @State private var share: Share?
    @State private var loaded = false
    @State private var busy = false
    @State private var slug = ""
    @Environment(AppModel.self) private var model
    @Environment(\.client) private var client

    private var link: URL? {
        guard let share, let client else { return nil }
        return URL(string: share.url, relativeTo: client.server)?.absoluteURL
    }

    var body: some View {
        Form {
            Section {
                Toggle(isOn: Binding(get: { share != nil }, set: { $0 ? publish() : unpublish() })) {
                    Label("Publish to the web", systemImage: "globe")
                }
                .disabled(!loaded || busy)
            } footer: {
                Text(share == nil ? "Anyone with the link can read the page and the pages inside it. They can't edit it." : "Anyone with this link can read it. Turn it off to take it down.")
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
                        .onSubmit { update(["slug": slug]) }
                    Toggle("Include notes on posts", isOn: Binding(get: { share.includeNotes }, set: { update(["includeNotes": $0]) }))
                } footer: {
                    Text("A custom address is letters, numbers and hyphens, like my-reading-list.")
                }
            }
        }
        .bookmarkioFont(.body)
        .task { await load() }
    }

    private func load() async {
        guard let client else { return }
        do {
            let all: [Share] = try await client.get("/api/device-sync/shares")
            share = all.first { $0.kind == "page" && $0.targetId == pageID }
            slug = share?.slug ?? ""
            loaded = true
        } catch { model.report(error) }
    }

    private func publish() {
        guard let client else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                share = try await client.send("POST", "/api/device-sync/shares", json: ["kind": "page", "targetId": pageID, "title": Self.publicationTitle(title)])
                UINotificationFeedbackGenerator().notificationOccurred(.success)
            } catch { model.report(error) }
        }
    }

    /// The server keeps a published page's title to 256 UTF-16 units (a page's own title can run to 500), so a long one is cut.
    static func publicationTitle(_ title: String) -> String {
        var cut = title
        while cut.utf16.count > 256 { cut.removeLast() }
        return cut
    }

    private func unpublish() {
        guard let client, let current = share else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                try await client.perform("DELETE", "/api/device-sync/shares/\(current.id)")
                share = nil
            } catch { model.report(error) }
        }
    }

    private func update(_ change: [String: Any]) {
        guard let client, let current = share else { return }
        Task {
            do { share = try await client.send("PATCH", "/api/device-sync/shares/\(current.id)", json: change) } catch { model.report(error); slug = share?.slug ?? "" }
        }
    }
}
