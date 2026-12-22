import SwiftUI

extension Color {
    /// "#2563eb" → a colour; anything else is grey.
    init(hex: String) {
        let digits = hex.hasPrefix("#") ? String(hex.dropFirst()) : hex
        guard digits.count == 6, let value = UInt32(digits, radix: 16) else { self = .gray; return }
        self = Color(red: Double((value >> 16) & 0xFF) / 255, green: Double((value >> 8) & 0xFF) / 255, blue: Double(value & 0xFF) / 255)
    }
}

/// A person's initial on their colour: how they appear beside their caret in a shared page.
struct PersonAvatar: View {
    let name: String
    let color: String
    @ScaledMetric private var size: CGFloat

    init(name: String, color: String, size: CGFloat = 28) {
        self.name = name
        self.color = color
        _size = ScaledMetric(wrappedValue: size)
    }

    var body: some View {
        Circle()
            .fill(Color(hex: color))
            .frame(width: size, height: size)
            .overlay {
                Text(name.prefix(1).uppercased())
                    .font(.system(size: size * 0.45, weight: .semibold, design: .rounded))
                    .foregroundStyle(.white)
            }
            .accessibilityHidden(true)
    }
}

/// A person in a list: their initial, their name over a line about them, and what they may do at the end.
struct PersonRow<Trailing: View>: View {
    let name: String
    let color: String
    let detail: String
    @ViewBuilder var trailing: Trailing

    var body: some View {
        HStack(spacing: 12) {
            Label {
                VStack(alignment: .leading, spacing: 2) {
                    Text(name).bookmarkioFont(.body, weight: .medium)
                    Text(detail).bookmarkioFont(.footnote).foregroundStyle(.secondary)
                }
            } icon: {
                PersonAvatar(name: name, color: color)
            }
            Spacer(minLength: 0)
            trailing.bookmarkioFont(.footnote).foregroundStyle(.secondary)
        }
    }
}

/// The colours the server hands out (PERSON_COLORS in sync-server/users.ts), so a picked one matches what others see.
let personColors = ["#2563eb", "#db2777", "#059669", "#d97706", "#7c3aed", "#dc2626", "#0891b2", "#65a30d", "#c026d3", "#ea580c"]

/// Your name and colour in shared pages.
struct ProfileView: View {
    @State var profile: Profile
    let onSaved: (Profile) -> Void
    @State private var saving: Task<Void, Never>?
    @Environment(Account.self) private var account

    var body: some View {
        Form {
            Section {
                HStack {
                    Spacer()
                    PersonAvatar(name: profile.name, color: profile.color, size: 72)
                    Spacer()
                }
                .listRowBackground(Color.clear)
            }
            Section {
                TextField("Name", text: $profile.name)
                    .textContentType(.name)
                    .onSubmit(save)
            } header: {
                Text("Name")
            } footer: {
                Text("Shown beside your caret when you and others edit a page together.").bookmarkioFont(.footnote)
            }
            Section("Colour") {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 5), spacing: 6) {
                    ForEach(personColors, id: \.self) { hex in
                        Button {
                            profile.color = hex
                            save()
                        } label: {
                            Circle()
                                .fill(Color(hex: hex))
                                .frame(width: 36, height: 36)
                                .overlay {
                                    if profile.color.lowercased() == hex { Image(systemName: "checkmark").font(.body.bold()).foregroundStyle(.white) }
                                }
                                .touchTarget()
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(UIColor(Color(hex: hex)).accessibilityName)
                        .accessibilityAddTraits(profile.color.lowercased() == hex ? .isSelected : [])
                    }
                }
                .padding(.vertical, 6)
            }
        }
        .rows()
        .navigationTitle("Profile")
        .navigationBarTitleDisplayMode(.inline)
        .onDisappear(perform: save)
    }

    private func save() {
        let name = profile.name.trimmingCharacters(in: .whitespaces), color = profile.color, earlier = saving
        saving = Task {
            await earlier?.value // one at a time: the colour picked last is the one that stays
            do {
                let saved = try await account.client.updateMe(name: name, color: color)
                onSaved(saved)
            } catch { account.report(error) }
        }
    }
}

/// Every device signed in to this account, each one possible to sign out.
struct DevicesView: View {
    @State private var devices: [SignedInDevice] = []
    @Environment(Account.self) private var account

    var body: some View {
        List {
            ForEach(devices) { device in
                Label {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(device.name).bookmarkioFont(.body, weight: .medium)
                        Text(device.current ? "This \(UIDevice.current.model)" : "Last seen \(Date(timeIntervalSince1970: device.lastSeen / 1000).formatted(.relative(presentation: .named)))")
                            .bookmarkioFont(.footnote)
                            .foregroundStyle(.secondary)
                    }
                } icon: {
                    Image(systemName: symbol(for: device.name))
                }
                .swipeActions {
                    if !device.current {
                        Button("Sign Out", role: .destructive) { signOut(device) }
                    }
                }
            }
        }
        .rows()
        .navigationTitle("Devices")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
    }

    private func symbol(for name: String) -> String {
        let n = name.lowercased()
        if n.contains("iphone") { return "iphone" }
        if n.contains("ipad") { return "ipad" }
        if n.contains("browser") || n.contains("web") { return "globe" }
        return "laptopcomputer"
    }

    private func load() async {
        do { devices = try await account.client.devices() } catch { account.report(error) }
    }

    private func signOut(_ device: SignedInDevice) {
        devices.removeAll { $0.id == device.id }
        Task { do { try await account.client.signOutDevice(id: device.id) } catch { account.report(error); await load() } }
    }
}

/// For a server's admin: its name, who may join, invite codes and the people on it.
struct ServerAdminView: View {
    typealias Settings = AdminSettings
    typealias Person = ServerMember
    typealias Invite = InviteCode

    let me: Profile
    @State private var settings: Settings?
    @State private var name = ""
    @State private var saving = false
    @State private var people: [Person] = []
    @State private var invites: [Invite] = []
    @State private var newCode: Invite?
    @State private var removing: Person?
    @Environment(Account.self) private var account

    var body: some View {
        Form {
            if let settings {
                Section {
                    TextField("Server name", text: $name).onSubmit(rename)
                    Picker("New people", selection: Binding(get: { settings.registration }, set: { self.settings?.registration = $0; update(["registration": $0]) })) {
                        Text("Anyone").tag("open")
                        Text("With an invite").tag("invite")
                        Text("No one").tag("closed")
                    }
                    .disabled(settings.registrationLocked || saving)
                } header: {
                    Text("Server")
                } footer: {
                    if settings.registrationLocked { Text("SYNC_REGISTRATION on the server sets who may join.").bookmarkioFont(.footnote) }
                }
            }
            Section {
                ForEach(invites) { invite in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(invite.hint.map { "\($0)…" } ?? "Invite").bookmarkioFont(.body, weight: .medium).monospaced()
                        Text(inviteDetail(invite)).bookmarkioFont(.footnote).foregroundStyle(.secondary)
                    }
                    .swipeActions { Button("Revoke", role: .destructive) { revoke(invite) } }
                }
                Button("New Invite Code", systemImage: "plus", action: createInvite)
            } header: {
                Text("Invites")
            } footer: {
                Text("A code lets one person create an account here for a week.").bookmarkioFont(.footnote)
            }
            Section("People") {
                ForEach(people) { person in
                    PersonRow(name: person.name, color: person.color, detail: person.email) {
                        if person.role == "admin" { Text("Admin") }
                    }
                    .contextMenu {
                        if person.id != me.id {
                            Button(person.role == "admin" ? "Make Member" : "Make Admin", systemImage: "person.badge.key") { setRole(person, person.role == "admin" ? "member" : "admin") }
                            Button("Remove from Server", systemImage: "person.badge.minus", role: .destructive) { removing = person }
                        }
                    }
                }
            }
        }
        .rows()
        .navigationTitle("Server")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
        .onDisappear(perform: rename)
        .alert("Invite Code", isPresented: Binding(get: { newCode != nil }, set: { if !$0 { newCode = nil } }), presenting: newCode) { invite in
            Button("Copy") { UIPasteboard.general.string = invite.code }
            Button("Done", role: .cancel) {}
        } message: { invite in
            Text("\(invite.code ?? "")\n\nThis is the only time the code is shown. Send it to the person you're inviting.")
        }
        .confirmationDialog("Remove \(removing?.name ?? "this person") from the server?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible, presenting: removing) { person in
            Button("Remove and Delete Their Library", role: .destructive) { remove(person) }
        } message: { _ in
            Text("Their account, library and pages are deleted from this server. This can't be undone.")
        }
    }

    private func inviteDetail(_ invite: Invite) -> String {
        var parts: [String] = []
        if let uses = invite.uses, let max = invite.maxUses { parts.append("\(uses) of \(max) used") }
        if let expires = invite.expires { parts.append("expires \(Date(timeIntervalSince1970: expires / 1000).formatted(.relative(presentation: .named)))") }
        return parts.joined(separator: ", ")
    }

    private func load() async {
        do {
            let settings = try await account.client.adminSettings()
            self.settings = settings
            name = settings.name
            people = try await account.client.members()
            invites = try await account.client.inviteCodes()
        } catch { account.report(error) }
    }

    private func rename() {
        if let settings, name != settings.name { update(["name": name]) }
    }

    private func update(_ change: [String: Any]) {
        saving = true
        Task {
            defer { saving = false }
            do { settings = try await account.client.updateAdminSettings(change) } catch { account.report(error); await load() }
        }
    }

    private func createInvite() {
        Task {
            do {
                newCode = try await account.client.createInviteCode()
                invites = try await account.client.inviteCodes()
            } catch { account.report(error) }
        }
    }

    private func revoke(_ invite: Invite) {
        invites.removeAll { $0.id == invite.id }
        Task { do { try await account.client.revokeInviteCode(id: invite.id) } catch { account.report(error); await load() } }
    }

    private func setRole(_ person: Person, _ role: String) {
        Task { do { people = try await account.client.setMemberRole(role, id: person.id) } catch { account.report(error) } }
    }

    private func remove(_ person: Person) {
        people.removeAll { $0.id == person.id }
        Task { do { try await account.client.removeMember(id: person.id) } catch { account.report(error); await load() } }
    }
}
