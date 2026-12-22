import SwiftUI

/// Transcript text on its way into a page, and when it is said.
struct Clip: Identifiable {
    let text: String
    let seconds: Int
    var id: String { "\(seconds) \(text)" }
}

/// Picks the page a clip goes to, or names a new one.
struct ClipSheet: View {
    let bookmark: String
    let clip: Clip
    /// Opens the page the clip went to.
    let done: (String) -> Void
    @State private var title = ""
    @State private var search = ""
    @State private var sending = false
    @Environment(Account.self) private var account
    @Environment(\.dismiss) private var dismiss

    private var pages: [PageSummary] {
        account.pages.pages
            .filter { $0.kind == nil && (search.isEmpty || $0.displayTitle.localizedStandardContains(search)) }
            .sorted { ($0.updatedAt ?? "") > ($1.updatedAt ?? "") }
    }

    /// An unnamed new page takes the post's name.
    private var newTitle: String {
        let typed = title.trimmingCharacters(in: .whitespaces)
        return typed.isEmpty ? account.library.posts[bookmark]?.headline ?? "Clip" : typed
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text(clip.text).bookmarkioFont(.subheadline).foregroundStyle(.secondary).lineLimit(4)
                }
                Section("New Page") {
                    TextField("Title (optional)", text: $title)
                        .onSubmit { send(.new(title: newTitle)) }
                    Button("Create Page", systemImage: "doc.badge.plus") { send(.new(title: newTitle)) }
                }
                if !pages.isEmpty {
                    Section("Add to a Page") {
                        ForEach(pages) { page in
                            Button { send(.page(page.id)) } label: { PageRow(page: page, children: 0) }
                                .buttonStyle(.plain)
                        }
                    }
                }
            }
            .bookmarkioFont(.body)
            .searchable(text: $search, prompt: "Find a page")
            .disabled(sending)
            .navigationTitle("Clip to Page")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
    }

    private func send(_ destination: ClipDestination) {
        guard !sending else { return }
        sending = true
        Task {
            defer { sending = false }
            do {
                let page = try await account.client.clip(clip.text, at: clip.seconds, of: bookmark, to: destination)
                dismiss()
                done(page)
            } catch { account.report(error) }
        }
    }
}
