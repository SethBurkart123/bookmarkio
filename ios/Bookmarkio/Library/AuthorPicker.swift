import SwiftUI

/// Who saved posts are by, most saved first, to show one author's.
struct AuthorPicker: View {
    @Binding var query: LibraryQuery
    @State private var text = ""
    @State private var creators: [Creator]?
    @ScaledMetric private var faceSize = 32
    @Environment(Account.self) private var account
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if query.author != nil, text.isEmpty {
                    Button("Any Author") { pick(nil) }
                }
                ForEach(creators ?? []) { creator in
                    Button { pick(creator) } label: {
                        HStack(spacing: 12) {
                            face(creator)
                            VStack(alignment: .leading) {
                                Text(creator.author).lineLimit(1)
                                Text(account.platformName(creator.plugin)).bookmarkioFont(.footnote).foregroundStyle(.secondary)
                            }
                            Spacer()
                            Text("\(creator.count)").monospacedDigit().foregroundStyle(.secondary)
                        }
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(query.author == creator.author && query.plugin == creator.plugin ? .isSelected : [])
                }
            }
            .overlay {
                if creators == nil { ProgressView() } else if creators?.isEmpty == true {
                    if text.isEmpty { ContentUnavailableView("No Authors", systemImage: "person") } else { ContentUnavailableView.search(text: text) }
                }
            }
            .rows()
            .navigationTitle("Author")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $text, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search Authors")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction) }
            }
            .task(id: text) { await load() }
        }
    }

    private func face(_ creator: Creator) -> some View {
        Group {
            if let avatar = creator.avatar {
                RemoteImage(reference: avatar)
            } else {
                PlatformBadge(plugin: creator.plugin, name: account.platformName(creator.plugin), size: 20)
            }
        }
        .frame(width: faceSize, height: faceSize)
        .clipShape(.circle)
        .accessibilityHidden(true)
    }

    private func load() async {
        do {
            let found = try await account.client.creators(matching: text)
            if !Task.isCancelled { creators = found }
        } catch {
            guard !error.isCancelled, !Task.isCancelled else { return }
            creators = account.library.creators(matching: text)
            account.report(error, quiet: true)
        }
    }

    private func pick(_ creator: Creator?) {
        if let creator {
            query.plugin = creator.plugin
            query.collection = nil
        }
        query.author = creator?.author
        dismiss()
    }
}
