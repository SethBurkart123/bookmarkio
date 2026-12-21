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
    var size: CGFloat = 32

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

/// The colours the server hands out (PERSON_COLORS in sync-server/users.ts), so a picked one matches what others see.
let personColors = ["#2563eb", "#db2777", "#059669", "#d97706", "#7c3aed", "#dc2626", "#0891b2", "#65a30d", "#c026d3", "#ea580c"]

/// Your name and colour in shared pages.
struct ProfileView: View {
    @State var profile: Profile
    let onSaved: (Profile) -> Void
    @Environment(AppModel.self) private var model
    @Environment(\.client) private var client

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
                Text("Shown beside your caret when you and others edit a page together.")
            }
            Section("Colour") {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 5), spacing: 14) {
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
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(hex)
                    }
                }
                .padding(.vertical, 6)
            }
        }
        .bookmarkioFont(.body)
        .navigationTitle("Profile")
        .navigationBarTitleDisplayMode(.inline)
        .onDisappear(perform: save)
    }

    private func save() {
        guard let client else { return }
        let name = profile.name.trimmingCharacters(in: .whitespaces), color = profile.color
        Task {
            do {
                let saved: Profile = try await client.send("PATCH", "/v1/me", json: ["name": name, "color": color])
                onSaved(saved)
            } catch { model.report(error) }
        }
    }
}

/// Every device signed in to this account, each one possible to sign out.
struct DevicesView: View {
    @State private var devices: [SignedInDevice] = []
    @Environment(AppModel.self) private var model
    @Environment(\.client) private var client

    var body: some View {
        List {
            ForEach(devices) { device in
                HStack(spacing: 12) {
                    Image(systemName: symbol(for: device.name)).frame(width: 28).foregroundStyle(.tint)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(device.name).bookmarkioFont(.body, weight: .medium)
                        Text(device.current ? "This iPhone" : "Last seen \(Date(timeIntervalSince1970: device.lastSeen / 1000).formatted(.relative(presentation: .named)))")
                            .bookmarkioFont(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
                .swipeActions {
                    if !device.current {
                        Button("Sign Out", role: .destructive) { signOut(device) }
                    }
                }
            }
        }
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
        guard let client else { return }
        do { devices = try await client.get("/v1/devices") } catch { model.report(error) }
    }

    private func signOut(_ device: SignedInDevice) {
        guard let client else { return }
        devices.removeAll { $0.id == device.id }
        Task { do { try await client.perform("DELETE", "/v1/devices/\(device.id)") } catch { model.report(error); await load() } }
    }
}

/// For a server's admin: its name, who may join, invite codes and the people on it.
struct ServerAdminView: View {
    struct Settings: Decodable { var name: String; var registration: String; let registrationLocked: Bool }
    struct Person: Decodable, Identifiable { let id: String; let email: String; let name: String; let color: String; let role: String }
    struct Invite: Decodable, Identifiable { let id: String; let hint: String?; let code: String?; let expires: Double?; let uses: Int?; let maxUses: Int? }

    let me: Profile
    @State private var settings: Settings?
    @State private var people: [Person] = []
    @State private var invites: [Invite] = []
    @State private var newCode: Invite?
    @State private var removing: Person?
    @Environment(AppModel.self) private var model
    @Environment(\.client) private var client

    var body: some View {
        Form {
            if let settings {
                Section {
                    TextField("Server name", text: Binding(get: { settings.name }, set: { self.settings?.name = $0 }))
                        .onSubmit { update(["name": self.settings?.name ?? ""]) }
                    Picker("New people", selection: Binding(get: { settings.registration }, set: { value in self.settings?.registration = value; update(["registration": value]) })) {
                        Text("Anyone").tag("open")
                        Text("With an invite").tag("invite")
                        Text("No one").tag("closed")
                    }
                    .disabled(settings.registrationLocked)
                } header: {
                    Text("Server")
                } footer: {
                    if settings.registrationLocked { Text("SYNC_REGISTRATION on the server sets who may join.") }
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
                Text("A code lets one person create an account here for a week.")
            }
            Section("People") {
                ForEach(people) { person in
                    HStack(spacing: 12) {
                        PersonAvatar(name: person.name, color: person.color, size: 30)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(person.name).bookmarkioFont(.body, weight: .medium)
                            Text(person.email).bookmarkioFont(.footnote).foregroundStyle(.secondary)
                        }
                        Spacer()
                        if person.role == "admin" { Text("Admin").bookmarkioFont(.footnote).foregroundStyle(.secondary) }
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
        .bookmarkioFont(.body)
        .navigationTitle("Server")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .refreshable { await load() }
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
        guard let client else { return }
        do {
            settings = try await client.get("/v1/admin/settings")
            people = try await client.get("/v1/admin/users")
            invites = try await client.get("/v1/admin/invites")
        } catch { model.report(error) }
    }

    private func update(_ change: [String: Any]) {
        guard let client else { return }
        Task { do { settings = try await client.send("PATCH", "/v1/admin/settings", json: change) } catch { model.report(error); await load() } }
    }

    private func createInvite() {
        guard let client else { return }
        Task {
            do {
                newCode = try await client.send("POST", "/v1/admin/invites", json: ["maxUses": 1, "days": 7])
                invites = try await client.get("/v1/admin/invites")
            } catch { model.report(error) }
        }
    }

    private func revoke(_ invite: Invite) {
        guard let client else { return }
        invites.removeAll { $0.id == invite.id }
        Task { do { try await client.perform("DELETE", "/v1/admin/invites/\(invite.id)") } catch { model.report(error); await load() } }
    }

    private func setRole(_ person: Person, _ role: String) {
        guard let client else { return }
        Task { do { people = try await client.send("PATCH", "/v1/admin/users/\(person.id)", json: ["role": role]) } catch { model.report(error) } }
    }

    private func remove(_ person: Person) {
        guard let client else { return }
        people.removeAll { $0.id == person.id }
        Task { do { try await client.perform("DELETE", "/v1/admin/users/\(person.id)") } catch { model.report(error); await load() } }
    }
}
