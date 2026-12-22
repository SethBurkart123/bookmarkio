import SwiftUI

// Settings that are the desktop's own: the phone shows what the server says about them and changes none of it.

struct PlatformsView: View {
    @Environment(Account.self) private var account

    var body: some View {
        ServerForm(title: "Connected Platforms") {
            async let accounts = account.client.accounts()
            async let plugins = account.client.plugins()
            return try await (accounts: accounts.filter { $0.plugin != "web" && $0.plugin != "files" }, plugins: plugins)
        } content: { server in
            Section {
                ForEach(server.accounts) { one in
                    LabeledContent {
                        Text("^[\(one.count ?? 0) post](inflect: true)")
                    } label: {
                        Label {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(one.title(among: server.plugins))
                                if let synced = one.lastSynced { Text("Synced \(synced, format: .relative(presentation: .named))").bookmarkioFont(.footnote).foregroundStyle(.secondary) }
                            }
                        } icon: {
                            PlatformBadge(plugin: one.plugin, name: account.platformName(one.plugin), size: 22)
                        }
                        .labelStyle(RowLabelStyle())
                    }
                }
            } footer: {
                Text((server.accounts.isEmpty ? "No platforms are connected. " : "") + "Connect a platform and sync it in Bookmarkio on your computer.").bookmarkioFont(.footnote)
            }
        }
    }
}

struct StorageView: View {
    @Environment(Account.self) private var account

    var body: some View {
        ServerForm(title: "Storage") {
            async let usage = account.client.mediaUsage()
            async let policy = account.client.mediaPolicy()
            async let accounts = account.client.accounts()
            async let plugins = account.client.plugins()
            return try await (usage: usage, policy: policy, accounts: accounts, plugins: plugins)
        } content: { server in
            Section("On the Server") {
                LabeledContent("Media", value: server.usage.total.formatted(.byteCount(style: .file)))
                ForEach(server.usage.accounts.sorted { $0.value > $1.value }, id: \.key) { id, bytes in
                    LabeledContent(server.accounts.first { $0.id == id }?.title(among: server.plugins) ?? id.capitalized, value: bytes.formatted(.byteCount(style: .file)))
                }
            }
            Section {
                if server.policy.enabled {
                    LabeledContent("Images", value: server.policy.images ? "Saved" : "Not saved")
                    LabeledContent("Videos", value: server.policy.videos ? "Saved" : "Not saved")
                    LabeledContent("Other files", value: server.policy.other ? "Saved" : "Not saved")
                    LabeledContent("Largest file", value: "\(server.policy.maxMb) MB")
                } else {
                    LabeledContent("Automatic downloads", value: "Off")
                }
            } header: {
                Text("Media Downloads")
            } footer: {
                Text(server.policy.enabled ? "Set in Bookmarkio on your computer." : "This server keeps what your devices upload and downloads nothing itself.").bookmarkioFont(.footnote)
            }
            DownloadsSection()
        }
    }
}

/// What this device keeps of the server's files.
private struct DownloadsSection: View {
    @Environment(Account.self) private var account
    @State private var kept = 0
    @State private var confirming = false

    var body: some View {
        Section {
            LabeledContent("Downloaded files", value: kept.formatted(.byteCount(style: .file)))
            Button("Remove Downloads", role: .destructive) { confirming = true }
                .disabled(kept == 0)
                .confirmationDialog("Remove downloaded files?", isPresented: $confirming, titleVisibility: .visible) {
                    Button("Remove Downloads", role: .destructive) {
                        Task {
                            await account.removeDownloads()
                            kept = account.store.mediaSize()
                        }
                    }
                } message: {
                    Text("Your library and changes not yet sent stay. Images and videos come from the server when you next open them.")
                }
        } header: {
            Text("On This \(UIDevice.current.model)")
        }
        .onAppear { kept = account.store.mediaSize() }
    }
}

struct SearchEnginesView: View {
    @Environment(Account.self) private var account

    var body: some View {
        ServerForm(title: "Search") {
            try await account.client.searchSettings()
        } content: { search in
            Section("Engines") {
                ForEach(search.engines, id: \.id) { engine in
                    LabeledContent(engine.name, value: engine.enabled ? "On" : "Off")
                }
            }
            if let reranker = search.rerankers.first(where: { $0.id == search.reranker }) {
                Section("Re-ranker") { Text(reranker.name) }
            }
            if let model = search.semantic.models.first(where: \.active) {
                Section("Model") { Text(model.name) }
            }
            Section {} footer: { Text("This server searches your library. Engines and models are chosen in Bookmarkio on your computer.").bookmarkioFont(.footnote) }
        }
    }
}

/// A Form of what the server answers, asked for when the screen opens and on pull to refresh.
private struct ServerForm<Value, Content: View>: View {
    let title: String
    let load: () async throws -> Value
    @ViewBuilder let content: (Value) -> Content
    @State private var value: Value?
    @State private var failed: String?
    @Environment(Account.self) private var account

    var body: some View {
        Form {
            if let value { content(value) }
        }
        .overlay {
            if value == nil {
                if let failed { ContentUnavailableView("Couldn't Load", systemImage: "exclamationmark.triangle", description: Text(failed)) } else { ProgressView() }
            }
        }
        .rows()
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .task { await reload() }
        .refreshable { await reload() }
    }

    private func reload() async {
        do {
            value = try await load()
        } catch {
            failed = error.localizedDescription
            account.report(error, quiet: true)
        }
    }
}
