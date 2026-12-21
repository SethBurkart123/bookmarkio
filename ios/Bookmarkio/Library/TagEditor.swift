import SwiftUI

/// A post's tags: the library's tags to tick, and a field for a new one.
struct TagEditor: View {
    let bookmark: Bookmark
    let onSaved: (Bookmark) -> Void
    @State private var selected: [String]
    @State private var newTag = ""
    @State private var saving = false
    @Environment(AppModel.self) private var model
    @Environment(\.client) private var client
    @Environment(\.dismiss) private var dismiss

    init(bookmark: Bookmark, onSaved: @escaping (Bookmark) -> Void) {
        self.bookmark = bookmark
        self.onSaved = onSaved
        _selected = State(initialValue: bookmark.tags)
    }

    private var all: [String] {
        let known = model.facets?.tags.map(\.name) ?? []
        return known + selected.filter { !known.contains($0) }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack {
                        TextField("New Tag", text: $newTag)
                            .textInputAutocapitalization(.never)
                            .submitLabel(.done)
                            .onSubmit(add)
                        if !newTag.trimmingCharacters(in: .whitespaces).isEmpty {
                            Button("Add", action: add).bookmarkioFont(.body, weight: .semibold)
                        }
                    }
                }
                Section {
                    ForEach(all, id: \.self) { tag in
                        Button {
                            if let i = selected.firstIndex(of: tag) { selected.remove(at: i) } else { selected.append(tag) }
                        } label: {
                            HStack {
                                Label(tag, systemImage: "tag").foregroundStyle(.primary)
                                Spacer()
                                if selected.contains(tag) { Image(systemName: "checkmark").foregroundStyle(.tint).fontWeight(.semibold) }
                            }
                        }
                    }
                }
            }
            .bookmarkioFont(.body)
            .navigationTitle("Tags")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction) }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() } else { Button("Done", action: save).disabled(selected == bookmark.tags) }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func add() {
        let tag = newTag.trimmingCharacters(in: .whitespaces)
        guard !tag.isEmpty else { return }
        if !selected.contains(tag) { selected.append(tag) }
        newTag = ""
    }

    private func save() {
        guard let client else { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                let updated = try await BookmarkActions.retag(bookmark, from: bookmark.tags, to: selected, client: client, library: model.library)
                onSaved(updated)
                await model.loadFacets()
                dismiss()
            } catch { model.report(error) }
        }
    }
}
