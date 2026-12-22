import SwiftUI

/// The tags of one post, or of several at once: the library's tags to tick, and a field for a new one. A tag only some of
/// them have shows a dash, and stays as it is unless tapped.
struct TagEditor: View {
    let posts: [Bookmark]
    var onSaved: () -> Void = {}
    @State private var added: [String] = []
    @State private var removed: [String] = []
    @State private var newTag = ""
    @Environment(Account.self) private var account
    @Environment(\.dismiss) private var dismiss

    private var all: [String] {
        let known = account.facets?.tags.map(\.name) ?? []
        return known + Set(posts.flatMap(\.tags) + added).subtracting(known).sorted()
    }

    /// How many of the posts have it, as ticked here.
    private func count(_ tag: String) -> Int {
        added.contains(tag) ? posts.count : removed.contains(tag) ? 0 : posts.count { $0.tags.contains(tag) }
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack {
                        TextField("New Tag", text: $newTag)
                            .textInputAutocapitalization(.never)
                            .submitLabel(.done)
                            .onSubmit(addNew)
                        if !newTag.trimmingCharacters(in: .whitespaces).isEmpty {
                            Button(action: addNew) { Text("Add").bookmarkioFont(.body, weight: .semibold).touchTarget() }
                        }
                    }
                }
                Section {
                    ForEach(all, id: \.self) { tag in
                        let count = count(tag)
                        Button { set(tag, on: count < posts.count) } label: {
                            HStack {
                                Label { Text(tag).foregroundStyle(.primary) } icon: { account.facets?.tags.first { $0.name == tag }?.mark ?? Image(systemName: "circle") }
                                Spacer()
                                if count > 0 { Image(systemName: count == posts.count ? "checkmark" : "minus").foregroundStyle(.tint).fontWeight(.semibold) }
                            }
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(count == posts.count ? .isSelected : [])
                        .accessibilityValue(count > 0 && count < posts.count ? "On \(count) of \(posts.count) posts" : "")
                    }
                }
            }
            .rows()
            .navigationTitle(posts.count == 1 ? "Tags" : "Tags for \(posts.count) Posts")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction) }
                ToolbarItem(placement: .confirmationAction) { Button("Done", action: save).disabled(added.isEmpty && removed.isEmpty) }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func set(_ tag: String, on: Bool) {
        added.removeAll { $0 == tag }
        removed.removeAll { $0 == tag }
        // Only what differs from the posts as they are is a change.
        if on, !posts.allSatisfy({ $0.tags.contains(tag) }) { added.append(tag) }
        if !on, posts.contains(where: { $0.tags.contains(tag) }) { removed.append(tag) }
    }

    private func addNew() {
        let tag = newTag.trimmingCharacters(in: .whitespaces)
        guard !tag.isEmpty else { return }
        // As the server does: a tag that differs only in case is the one there is.
        set(all.first { $0.caseInsensitiveCompare(tag) == .orderedSame } ?? tag, on: true)
        newTag = ""
    }

    private func save() {
        addNew()
        account.library.edit(BookmarkEdit(ids: Set(posts.map(\.id)), addTags: added, removeTags: removed))
        onSaved()
        dismiss()
    }
}
