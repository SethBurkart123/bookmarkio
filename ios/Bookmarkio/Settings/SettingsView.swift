import SwiftUI

/// The account and server this iPhone uses, and what the app can't do yet so it points to where it can.
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(Account.self) private var account
    @State private var confirmingSignOut = false
    /// Nil on a server from before accounts had profiles: those rows stay hidden.
    @State private var profile: Profile?
    @State private var safari: URL?

    var body: some View {
        NavigationStack {
            Form {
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
                    NavigationLink { AccountView() } label: { LabeledContent("Account", value: account.client.email) }
                    LabeledContent("Server") {
                        HStack(spacing: 6) {
                            Circle().fill(account.online == nil ? Color.secondary : account.online! ? Color.green : Color.red).frame(width: 8, height: 8)
                            Text(ServerAddress.display(account.client.server)).lineLimit(1).truncationMode(.middle)
                        }
                    }
                    Button("Open Bookmarkio on the Web", systemImage: "safari") { safari = account.client.server }
                } footer: {
                    Text(account.online == false ? "This \(UIDevice.current.model) can't reach the server right now. Check that it's on the same network or tailnet." : "Changes sync with your other devices through this server.")
                }

                if let facets = account.facets {
                    Section("Library") {
                        LabeledContent("Saved posts", value: "\(facets.plugins.reduce(0) { $0 + $1.count })")
                        LabeledContent("Platforms", value: "\(facets.plugins.count)")
                        LabeledContent("Tags", value: "\(facets.tags.count)")
                    }
                }

                Section {
                    NavigationLink { PlatformsView() } label: { Label("Connected Platforms", systemImage: "link") }
                    NavigationLink { StorageView() } label: { Label("Storage", systemImage: "internaldrive") }
                    NavigationLink { SearchEnginesView() } label: { Label("Search", systemImage: "magnifyingglass") }
                } footer: {
                    Text("AI connections, keyboard shortcuts and updates are set in Bookmarkio on your computer.")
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
                        .confirmationDialog("Sign out of \(ServerAddress.display(account.client.server))?", isPresented: $confirmingSignOut, titleVisibility: .visible) {
                            Button("Sign Out", role: .destructive) { model.signOut() }
                        } message: {
                            Text("Your library stays on the server." + (account.library.unsent.isEmpty ? "" : " Changes that haven't reached it yet are lost."))
                        }
                }
                Section {
                    LabeledContent("Version", value: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")
                }
            }
            .bookmarkioFont(.body)
            .navigationTitle("Settings")
            .task { await loadProfile() }
            .refreshable {
                await account.refresh()
                await loadProfile()
            }
            .sheet(item: $safari) { SafariView(url: $0).ignoresSafeArea() }
        }
    }

    private func loadProfile() async {
        do { profile = try await account.client.me() } catch let error as ServerError where error.status == 404 { profile = nil } catch { account.report(error, quiet: true) }
    }
}
