import SwiftUI

/// Untagged posts, each with the tag of yours that fits it best, to accept or skip.
struct SuggestedTagsView: View {
    @State private var suggestions: [TagSuggestion]?
    @State private var failed = false
    @Environment(Account.self) private var account

    var body: some View {
        List(suggestions ?? []) { suggestion in
            HStack(spacing: 0) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(suggestion.title).lineLimit(3)
                    TagChip(name: suggestion.tag).bookmarkioFont(.caption, weight: .medium)
                }
                .accessibilityElement(children: .combine)
                Spacer()
                Button { skip(suggestion) } label: { Label("Skip", systemImage: "xmark.circle").touchTarget() }.tint(.secondary)
                Button { accept([suggestion]) } label: { Label("Accept", systemImage: "checkmark.circle.fill").touchTarget() }
            }
            .labelStyle(.iconOnly)
            .imageScale(.large)
            .buttonStyle(.borderless)
            .swipeActions(edge: .leading) { Button("Accept", systemImage: "checkmark") { accept([suggestion]) }.tint(.green) }
            .swipeActions { Button("Skip", systemImage: "xmark") { skip(suggestion) }.tint(.gray) }
        }
        .rows()
        .overlay {
            if failed {
                ContentUnavailableView {
                    Label("Couldn't Load Suggestions", systemImage: "wifi.exclamationmark")
                } actions: {
                    Button("Try Again") { Task { await load() } }.buttonStyle(.borderedProminent)
                }
            } else if suggestions == nil {
                ProgressView()
            } else if suggestions?.isEmpty == true {
                ContentUnavailableView("Nothing to Suggest", systemImage: "sparkles", description: Text("Untagged posts that fit one of your tags show up here."))
            }
        }
        .navigationTitle("Suggested Tags")
        .toolbar {
            Button("Accept All") { accept(suggestions ?? []) }.disabled(suggestions?.isEmpty != false)
        }
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        failed = false
        do { suggestions = try await account.client.tagSuggestions() } catch {
            guard !error.isCancelled else { return }
            failed = suggestions == nil
            account.report(error)
        }
    }

    private func skip(_ suggestion: TagSuggestion) {
        withAnimation { suggestions?.removeAll { $0.id == suggestion.id } }
    }

    private func accept(_ accepted: [TagSuggestion]) {
        let tags = Dictionary(accepted.map { ($0.id, $0.tag) }, uniquingKeysWith: { $1 })
        let before = suggestions
        withAnimation { suggestions?.removeAll { tags[$0.id] != nil } }
        Task {
            do {
                try await account.client.accept(accepted)
                account.library.retag { post in if let tag = tags[post.id], post.tags.isEmpty { post.tags = [tag] } }
                await account.loadFacets()
            } catch {
                suggestions = before
                account.report(error)
            }
        }
    }
}
