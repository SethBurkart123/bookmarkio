import SwiftUI

/// Sharing a page the way Notion lays it out: Share invites people on this server and sets who else can open it;
/// Publish puts a read-only copy on the web at a link anyone can open. Only the owner publishes, so a page shared with
/// you shows Share alone.
struct PageShareSheet: View {
    let page: PageAddress
    let title: String
    /// This person took themselves off the page.
    var onLeft: () -> Void = {}
    @State private var pane = Pane.share
    @Environment(\.dismiss) private var dismiss

    enum Pane { case share, publish }

    var body: some View {
        NavigationStack {
            Group {
                switch pane {
                case .share: PageAccess(page: page, onLeft: onLeft)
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
                    .background(.bar)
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
    /// Set on the sheet's own page, not on one opened from "Pages inside".
    var onLeft: (() -> Void)?
    @State private var panel: PageAccessPanel?
    @State private var unsupported = false
    @State private var email = ""
    @State private var role = ShareRole.edit
    @State private var busy = false
    @State private var leaving = false
    @Environment(Account.self) private var account

    var body: some View {
        Form {
            if unsupported {
                Section {
                    Label("Your server doesn't share pages with people yet. Update it to the version with page sharing, then share from here.", systemImage: "info.circle")
                        .foregroundStyle(.secondary)
                }
            } else if let panel {
                if panel.page.private {
                    privateNote(panel)
                } else {
                    invitation(panel)
                    people(panel)
                    general(panel)
                    if panel.canManage {
                        sharing(panel)
                        inside(panel)
                    }
                }
                if onLeft != nil, !panel.you.owner {
                    Section {
                        Button("Leave Page", role: .destructive) { leaving = true }.disabled(busy)
                    }
                }
            } else {
                ProgressView()
            }
        }
        .bookmarkioFont(.body)
        .task { await load() }
        .confirmationDialog("Leave this page?", isPresented: $leaving, titleVisibility: .visible) {
            Button("Leave", role: .destructive, action: leave)
        } message: {
            Text("It goes from Shared with You. Someone with full access can invite you again.")
        }
    }

    private func privateNote(_ panel: PageAccessPanel) -> some View {
        Section {
            if let from = panel.page.privateFrom, from.id != page.id {
                Label("\(from.displayTitle) is private, so nothing inside it can be shared or published.", systemImage: "lock")
            } else {
                Label("This page is private. Private pages can't be shared or published.", systemImage: "lock")
                if panel.you.owner {
                    Button("Make It Shareable", action: makeShareable).disabled(busy)
                }
            }
        }
    }

    @ViewBuilder private func invitation(_ panel: PageAccessPanel) -> some View {
        if panel.canInvite {
            Section {
                TextField("Emails, separated by commas", text: $email)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .onSubmit(invite)
                Picker("Access", selection: $role) {
                    ForEach(panel.grantable) { Text($0.label).tag($0) }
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
    }

    private func people(_ panel: PageAccessPanel) -> some View {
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
                PersonAccessRow(person: person, roles: panel.grantable, editable: panel.canManage && !person.you && !busy) { change(person, to: $0) }
            }
        }
    }

    private func general(_ panel: PageAccessPanel) -> some View {
        let general = panel.general, open = general.audience == "link"
        return Section {
            Picker("Who can open it", selection: Binding(get: { open }, set: { setGeneral(["audience": $0 ? "link" : "invited"]) })) {
                Text("Only people invited").tag(false)
                Text("Anyone with the link").tag(true)
            }
            .disabled(!panel.canManage || busy)
            if open {
                Picker("People with the link", selection: Binding(get: { general.role }, set: { setGeneral(["role": $0.rawValue]) })) {
                    Text(ShareRole.edit.label).tag(ShareRole.edit)
                    Text(ShareRole.view.label).tag(ShareRole.view)
                }
                .disabled(!panel.canManage || busy)
                if panel.canManage {
                    Menu {
                        ForEach([("never", "Never"), ("1d", "1 day"), ("7d", "7 days"), ("30d", "30 days")], id: \.0) { value, label in
                            Button(label) { setGeneral(["expires": value]) }
                        }
                    } label: {
                        LabeledContent("Link expires") {
                            HStack(spacing: 4) {
                                Text(general.expiry)
                                Image(systemName: "chevron.up.chevron.down").imageScale(.small)
                            }
                            .foregroundStyle(Theme.brand)
                        }
                    }
                    .tint(.primary)
                    .disabled(busy)
                }
                if general.expired {
                    Text("The link has expired, so it opens nothing.").foregroundStyle(.secondary)
                } else if let link = general.link.flatMap(URL.init(string:)) {
                    ShareLink(item: link) { Label("Share Link", systemImage: "square.and.arrow.up") }
                    Button("Copy Link", systemImage: "link") { UIPasteboard.general.url = link }
                    if panel.canManage, general.inheritedFrom == nil {
                        Button("Reset Link", systemImage: "arrow.clockwise", role: .destructive, action: resetLink)
                    }
                }
            } else if let link = URL(string: panel.pageUrl) {
                Button("Copy Link", systemImage: "link") { UIPasteboard.general.url = link }
            }
            if panel.canManage, general.canInherit {
                Button("Same as the Page Above", systemImage: "arrow.turn.left.up") { setGeneral(["inherit": true]) }.disabled(busy)
            }
        } header: {
            Text("General access")
        } footer: {
            if let from = general.inheritedFrom {
                Text("Set on \(from.displayTitle). Changing it here overrides that for this page.")
            } else if open {
                Text(panel.canManage ? "Anyone who has the address can open it. Reset the link to cut off the old address." : "Anyone who has the address can open it.")
            }
        }
    }

    private func sharing(_ panel: PageAccessPanel) -> some View {
        Section {
            Toggle("Editors can share", isOn: Binding(get: { panel.editorsCanShare.value }, set: { setEditorsCanShare($0) }))
                .disabled(busy)
        } footer: {
            Text("People who can edit can invite others to view or edit." + (panel.editorsCanShare.inheritedFrom.map { " Set on \($0.displayTitle)." } ?? ""))
        }
    }

    @ViewBuilder private func inside(_ panel: PageAccessPanel) -> some View {
        if !panel.overrides.isEmpty {
            Section {
                ForEach(panel.overrides) { below in
                    NavigationLink {
                        PageAccess(page: PageAddress(owner: page.owner, id: below.page.id))
                            .navigationTitle(below.page.displayTitle)
                    } label: {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(below.page.displayTitle)
                            Text(below.summary).bookmarkioFont(.footnote).foregroundStyle(.secondary)
                        }
                    }
                    .swipeActions { follow(below) }
                    .contextMenu { follow(below) }
                }
            } header: {
                Text("Pages inside with their own access")
            } footer: {
                Text("Swipe one to have it follow this page again.")
            }
        }
    }

    private func follow(_ below: PageAccessPanel.Below) -> some View {
        Button("Follow This Page", systemImage: "arrow.turn.left.up") {
            let page = page
            apply { try await $0.restore(below.page.id, under: page) }
        }
        .tint(.indigo)
    }

    private func load() async {
        do { panel = try await account.client.pageAccess(page) } catch let error as ServerError where error.status == 404 { unsupported = true } catch { account.report(error) }
    }

    /// Runs one change; the server answers with the whole panel as it now stands. A failed change reloads it.
    private func apply(_ change: @escaping @MainActor (BookmarkioClient) async throws -> PageAccessPanel, then done: @escaping () -> Void = {}) {
        busy = true
        Task {
            defer { busy = false }
            do {
                panel = try await change(account.client)
                done()
            } catch {
                account.report(error)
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

    private func change(_ person: PageAccessPanel.Person, to role: String) {
        let page = page, email = person.email
        apply { try await $0.setAccess(role, for: email, on: page) }
    }

    private func setGeneral(_ change: [String: Any]) {
        let page = page
        apply { try await $0.setGeneralAccess(change, on: page) }
    }

    private func setEditorsCanShare(_ on: Bool) {
        let page = page
        apply { try await $0.setEditorsCanShare(on, on: page) }
    }

    private func resetLink() {
        let page = page
        apply { try await $0.resetLink(on: page) }
    }

    private func makeShareable() {
        let page = page
        apply { client in
            try await client.updatePage(id: page.id, ["private": false])
            return try await client.pageAccess(page)
        }
    }

    private func leave() {
        busy = true
        Task {
            defer { busy = false }
            do {
                try await account.client.leave(page)
                onLeft?()
                try? await account.pages.reload()
            } catch { account.report(error) }
        }
    }
}

/// One person on the page: their role as a menu for whoever manages it, with Remove at the end.
private struct PersonAccessRow: View {
    let person: PageAccessPanel.Person
    let roles: [ShareRole]
    let editable: Bool
    /// A role, "remove", or "inherit" for what a page above says.
    let onChange: (String) -> Void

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
                            onChange(role.rawValue)
                        } label: {
                            if role == person.shareRole { Label(role.label, systemImage: "checkmark") } else { Text(role.label) }
                        }
                    }
                    Divider()
                    if let above = person.overrides?.title ?? (person.role == "none" ? person.inheritedFrom?.displayTitle : nil) {
                        Button("Same as \(above.isEmpty ? "the page above" : above)") { onChange("inherit") }
                    }
                    if person.role != "none" {
                        Button("Remove", role: .destructive) { onChange("remove") }
                    }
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
        if person.role == "none" {
            parts.append("Removed from this page")
        } else if let from = person.inheritedFrom {
            parts.append("from \(from.displayTitle)")
        } else if let above = person.overrides {
            parts.append("changed here from \(above.role.label)")
        }
        return parts.joined(separator: " · ")
    }
}
