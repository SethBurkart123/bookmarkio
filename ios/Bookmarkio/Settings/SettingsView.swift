import SwiftUI

/// The account and server this iPhone uses, and what the app can't do yet so it points to where it can.
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(Account.self) private var account
    @Environment(\.horizontalSizeClass) private var width
    @State private var confirmingSignOut = false
    /// Nil on a server from before accounts had profiles: those rows stay hidden.
    @State private var profile: Profile?
    @State private var safari: URL?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    if let profile {
                        NavigationLink {
                            ProfileView(profile: profile) { self.profile = $0 }
                        } label: {
                            PersonRow(name: profile.name, color: profile.color, detail: profile.email) {}
                        }
                        NavigationLink { DevicesView() } label: { Label("Devices", systemImage: "iphone") }
                    }
                    NavigationLink { AccountView() } label: { Label("Password and Account", systemImage: "key") }
                }
                Section {
                    LabeledContent {
                        HStack(spacing: 6) {
                            Image(systemName: "circle.fill").imageScale(.small).font(.caption2).foregroundStyle(account.online == nil ? Color.secondary : account.online! ? Color.green : Color.red)
                            Text(ServerAddress.display(account.client.server)).lineLimit(1).truncationMode(.middle)
                        }
                    } label: {
                        Label("Server", systemImage: "server.rack").labelStyle(RowLabelStyle())
                    }
                    if let profile, profile.isAdmin {
                        NavigationLink { ServerAdminView(me: profile) } label: { Label("Manage Server", systemImage: "person.2") }
                    }
                    Button { safari = account.client.server } label: { Label("Open on the Web", systemImage: "safari") }
                        .foregroundStyle(.primary)
                } footer: {
                    Text(account.online == false ? "This \(UIDevice.current.model) can't reach the server right now. Check that it's on the same network or tailnet." : "Changes sync with your other devices through this server.").bookmarkioFont(.footnote)
                }

                Section {
                    if let facets = account.facets {
                        LabeledContent { Text("\(facets.plugins.reduce(0) { $0 + $1.count })") } label: { Label("Saved Posts", systemImage: "bookmark").labelStyle(RowLabelStyle()) }
                    }
                    NavigationLink { PlatformsView() } label: { Label("Connected Platforms", systemImage: "link") }
                    NavigationLink { StorageView() } label: { Label("Storage", systemImage: "internaldrive") }
                    NavigationLink { SearchEnginesView() } label: { Label("Search", systemImage: "magnifyingglass") }
                } footer: {
                    Text("AI connections, keyboard shortcuts and updates are set in Bookmarkio on your computer.").bookmarkioFont(.footnote)
                }

                Section {
                    Link(destination: URL(string: UIApplication.openSettingsURLString)!) {
                        Label("Text Size and Appearance", systemImage: "textformat.size")
                    }
                    .foregroundStyle(.primary)
                } footer: {
                    Text("Bookmarkio follows your \(UIDevice.current.model)'s text size and light or dark appearance.").bookmarkioFont(.footnote)
                }

                Section {
                    Button("Sign Out", role: .destructive) { confirmingSignOut = true }
                        .confirmationDialog("Sign out of \(ServerAddress.display(account.client.server))?", isPresented: $confirmingSignOut, titleVisibility: .visible) {
                            Button("Sign Out", role: .destructive) { model.signOut() }
                        } message: {
                            Text("Your library stays on the server." + (account.library.unsent.isEmpty ? "" : " Changes that haven't reached it yet are lost."))
                        }
                } footer: {
                    Text("Version \(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "")").bookmarkioFont(.footnote)
                }
            }
            .rows()
            .navigationTitle("Settings")
            .toolbarTitleDisplayMode(width == .compact ? .large : .inline)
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
