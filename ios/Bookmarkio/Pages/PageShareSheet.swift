import SwiftUI

/// Sharing a page the way Notion lays it out: Share invites people on this server and sets who else can open it;
/// Publish puts a read-only copy on the web at a link anyone can open. Only the owner publishes, so a page shared with
/// you shows Share alone.
struct PageShareSheet: View {
    let page: PageAddress
    let title: String
    @State private var pane = Pane.share
    @Environment(\.dismiss) private var dismiss

    enum Pane { case share, publish }

    var body: some View {
        NavigationStack {
            Group {
                switch pane {
                case .share: PageAccess(page: page)
                case .publish: PagePublish(pageID: page.id, title: title)
                }
            }
            .safeAreaInset(edge: .top) {
                if page.isOwn {
                    Picker("Share", selection: $pane) {
                        Text("Share").tag(Pane.share)
                        Text("Publish").tag(Pane.publish)
                    }
                    .pickerStyle(.segmented)
                    .padding(.horizontal)
                    .padding(.bottom, 8)
                }
            }
            .navigationTitle(title.isEmpty ? "Untitled" : title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.keyboardShortcut(.cancelAction) } }
        }
        .presentationDetents([.medium, .large])
    }
}

/// People and links: who has the page, at what role, and whether anyone with the link can open it.
private struct PageAccess: View {
    let page: PageAddress
    @State private var panel: PageAccessPanel?
    @State private var unsupported = false
    @State private var email = ""
    @State private var role = ShareRole.edit
    @State private var busy = false
    @Environment(AppModel.self) private var model
    @Environment(\.client) private var client

    /// What this person may hand on: up to their own role when they manage the page, else edit or view.
    private var roles: [ShareRole] {
        guard let panel else { return [] }
        return panel.canManage ? panel.you.role.grantable : ShareRole.edit.grantable
    }

    var body: some View {
        Form {
            if unsupported {
                Section {
                    Label("Your server doesn't share pages with people yet. Update it to the version with page sharing, then share from here.", systemImage: "info.circle")
                        .foregroundStyle(.secondary)
                }
            } else if let panel {
                if panel.canInvite {
                    Section {
                        TextField("Emails, separated by commas", text: $email)
                            .keyboardType(.emailAddress)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .onSubmit(invite)
                        Picker("Access", selection: $role) {
                            ForEach(roles) { Text($0.label).tag($0) }
                        }
                        Button(action: invite) {
                            if busy { ProgressView() } else { Text("Invite") }
                        }
                        .disabled(!email.contains("@") || busy)
                    } footer: {
                        Text("They see it under Shared with You and edit it with you live, each with their own caret.")
                    }
                } else {
                    Section {
                        Text("You \(panel.you.role == .comment ? "can comment on" : panel.you.role == .view ? "can view" : "can edit") this page. People with full access can share it.")
                            .foregroundStyle(.secondary)
                    }
                }
                Section("People with access") {
                    HStack(spacing: 12) {
                        PersonAvatar(name: panel.owner.name ?? panel.owner.email, color: panel.owner.color ?? "", size: 30)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(panel.owner.name ?? panel.owner.email).bookmarkioFont(.body, weight: .medium)
                            Text(panel.owner.email).bookmarkioFont(.footnote).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Text("Owner").bookmarkioFont(.footnote).foregroundStyle(.secondary)
                    }
                    ForEach(panel.people) { person in
                        PersonAccessRow(person: person, roles: roles, editable: panel.canManage && !person.you && !busy) { change(person, to: $0) }
                    }
                }
                Section {
                    Picker("Who can open it", selection: Binding(get: { panel.general.audience == "link" }, set: { setLink($0) })) {
                        Text("Only people invited").tag(false)
                        Text("Anyone with the link").tag(true)
                    }
                    .disabled(!panel.canManage || busy)
                    if panel.general.audience == "link" {
                        Picker("People with the link", selection: Binding(get: { panel.general.role }, set: { setLink(true, role: $0) })) {
                            Text(ShareRole.edit.label).tag(ShareRole.edit)
                            Text(ShareRole.view.label).tag(ShareRole.view)
                        }
                        .disabled(!panel.canManage || busy)
                        if panel.general.expired {
                            Text("The link has expired.").foregroundStyle(.secondary)
                        } else if let link = panel.general.link.flatMap(URL.init(string:)) {
                            ShareLink(item: link) { Label("Share Link", systemImage: "square.and.arrow.up") }
                            Button("Copy Link", systemImage: "link") { UIPasteboard.general.url = link }
                            if panel.canManage {
                                Button("Reset Link", systemImage: "arrow.clockwise", role: .destructive, action: resetLink)
                            }
                        }
                    }
                } header: {
                    Text("General access")
                } footer: {
                    if let from = panel.general.inheritedFrom {
                        Text("Set on \(from.displayTitle).")
                    } else if panel.general.audience == "link" {
                        Text("Anyone who has the address can open it. Reset the link to cut off the old address.")
                    }
                }
            } else {
                ProgressView()
            }
        }
        .bookmarkioFont(.body)
        .task { await load() }
    }

    private func load() async {
        guard let client else { return }
        do { panel = try await client.pageAccess(page) } catch let error as ServerError where error.status == 404 { unsupported = true } catch { model.report(error) }
    }

    /// Runs one change; the server answers with the whole panel as it now stands. A failed change reloads it.
    private func apply(_ change: @escaping (BookmarkioClient) async throws -> PageAccessPanel, then done: @escaping () -> Void = {}) {
        guard let client else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                panel = try await change(client)
                done()
            } catch {
                model.report(error)
                await load()
            }
        }
    }

    private func invite() {
        let emails = email.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { $0.contains("@") }
        guard !emails.isEmpty else { return }
        let role = role, page = page
        apply({ try await $0.invite(emails, as: role, to: page) }, then: { email = "" })
    }

    private func change(_ person: PageAccessPanel.Person, to role: ShareRole?) {
        let page = page, email = person.email
        apply { try await $0.setAccess(role, for: email, on: page) }
    }

    private func setLink(_ link: Bool, role: ShareRole? = nil) {
        let page = page
        apply { try await $0.setGeneralAccess(link: link, role: role, on: page) }
    }

    private func resetLink() {
        let page = page
        apply { try await $0.resetLink(on: page) }
    }
}

/// One person on the page: their role as a menu for whoever manages it, with Remove at the end.
private struct PersonAccessRow: View {
    let person: PageAccessPanel.Person
    let roles: [ShareRole]
    let editable: Bool
    let onChange: (ShareRole?) -> Void

    private var roleLabel: String { person.shareRole?.label ?? "No access" }

    var body: some View {
        HStack(spacing: 12) {
            PersonAvatar(name: person.name ?? person.email, color: person.color ?? "", size: 30)
            VStack(alignment: .leading, spacing: 1) {
                Text(person.name ?? person.email).bookmarkioFont(.body, weight: .medium)
                Text(detail).bookmarkioFont(.footnote).foregroundStyle(.secondary)
            }
            Spacer()
            if editable {
                Menu {
                    ForEach(roles) { role in
                        Button {
                            onChange(role)
                        } label: {
                            if role == person.shareRole { Label(role.label, systemImage: "checkmark") } else { Text(role.label) }
                        }
                    }
                    Divider()
                    Button("Remove", role: .destructive) { onChange(nil) }
                } label: {
                    Text(roleLabel).bookmarkioFont(.footnote)
                }
            } else {
                Text(roleLabel).bookmarkioFont(.footnote).foregroundStyle(.secondary)
            }
        }
    }

    private var detail: String {
        var parts = [person.email]
        if person.you { parts.append("You") }
        if person.pending { parts.append("Invited") }
        if let from = person.inheritedFrom { parts.append("from \(from.displayTitle)") }
        return parts.joined(separator: " · ")
    }
}

private struct PagePublish: View {
    let pageID: String
    let title: String
    @State private var share: Publication?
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
            share = try await client.publications().first { $0.kind == "page" && $0.targetId == pageID }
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
                share = try await client.publish(pageID: pageID, title: Self.publicationTitle(title))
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
                try await client.unpublish(id: current.id)
                share = nil
            } catch { model.report(error) }
        }
    }

    private func update(_ change: [String: Any]) {
        guard let client, let current = share else { return }
        Task {
            do { share = try await client.updatePublication(id: current.id, change) } catch { model.report(error); slug = share?.slug ?? "" }
        }
    }
}
