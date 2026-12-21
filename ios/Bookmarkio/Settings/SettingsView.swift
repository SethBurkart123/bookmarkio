import SwiftUI

/// The account and server this iPhone uses, and what the app can't do yet so it points to where it can.
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.client) private var client
    @State private var reachable: Bool?
    @State private var confirmingSignOut = false
    /// Nil on a server from before accounts had profiles: those rows stay hidden.
    @State private var profile: Profile?
    @State private var safari: URL?

    var body: some View {
        NavigationStack {
            Form {
                if let client {
                    if let profile {
                        Section {
                            NavigationLink {
                                ProfileView(profile: profile) { self.profile = $0 }
                            } label: {
                                HStack(spacing: 12) {
                                    PersonAvatar(name: profile.name, color: profile.color, size: 44)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(profile.name).bookmarkioFont(.headline, weight: .semibold)
                                        Text(profile.email).bookmarkioFont(.footnote).foregroundStyle(.secondary)
                                    }
                                }
                                .padding(.vertical, 2)
                            }
                            NavigationLink { DevicesView() } label: { Label("Devices", systemImage: "laptopcomputer.and.iphone") }
                            if profile.isAdmin {
                                NavigationLink { ServerAdminView(me: profile) } label: { Label("Server and People", systemImage: "person.2") }
                            }
                        }
                    }
                    Section {
                        LabeledContent("Account", value: client.email)
                        LabeledContent("Server") {
                            HStack(spacing: 6) {
                                Circle().fill(reachable == nil ? Color.secondary : reachable! ? Color.green : Color.red).frame(width: 8, height: 8)
                                Text(ServerAddress.display(client.server)).lineLimit(1).truncationMode(.middle)
                            }
                        }
                        Button("Open Bookmarkio on the Web", systemImage: "safari") { safari = client.server }
                    } footer: {
                        Text(reachable == false ? "This \(UIDevice.current.model) can't reach the server right now. Check that it's on the same network or tailnet." : "Changes sync with your other devices through this server.")
                    }

                    if let facets = model.facets {
                        Section("Library") {
                            LabeledContent("Saved posts", value: "\(facets.plugins.reduce(0) { $0 + $1.count })")
                            LabeledContent("Platforms", value: "\(facets.plugins.count)")
                            LabeledContent("Tags", value: "\(facets.tags.count)")
                        }
                    }

                    Section {
                        Link(destination: URL(string: UIApplication.openSettingsURLString)!) {
                            Label("Text Size and Appearance", systemImage: "textformat.size")
                        }
                    } footer: {
                        Text("Bookmarkio follows your \(UIDevice.current.model)'s text size and light or dark appearance.")
                    }

                    Section {
                        Button("Sign Out", role: .destructive) { confirmingSignOut = true }
                            .confirmationDialog("Sign out of \(ServerAddress.display(client.server))?", isPresented: $confirmingSignOut, titleVisibility: .visible) {
                                Button("Sign Out", role: .destructive) { model.signOut() }
                            } message: {
                                Text("Your library stays on the server.")
                            }
                    }
                }
                Section {
                    LabeledContent("Version", value: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")
                }
            }
            .bookmarkioFont(.body)
            .navigationTitle("Settings")
            .task { await check() }
            .refreshable { await check() }
            .sheet(item: $safari) { SafariView(url: $0).ignoresSafeArea() }
        }
    }

    private func check() async {
        guard let client else { return }
        do {
            _ = try await client.runtime()
            reachable = true
            profile = try? await client.me()
        } catch {
            reachable = false
        }
    }
}
