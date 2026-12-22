import SwiftUI

/// Every tag: open its posts, rename it, give it a colour and icon, or delete it.
struct TagsView: View {
    @State private var editing: Facets.Tag?
    @State private var deleting: Facets.Tag?
    @Environment(Account.self) private var account

    var body: some View {
        let tags = account.facets?.tags ?? []
        List(tags) { tag in
            NavigationLink(value: Route.library(LibraryQuery(tag: tag.name))) {
                LabeledContent { Text("\(tag.count)").monospacedDigit() } label: { Label { Text(tag.name) } icon: { tag.mark }.labelStyle(RowLabelStyle()) }
            }
            .swipeActions {
                Button("Delete", systemImage: "trash") { deleting = tag }.tint(.red)
                Button("Edit", systemImage: "pencil") { editing = tag }.tint(.orange)
            }
            .contextMenu {
                Button("Rename, Colour & Icon", systemImage: "pencil") { editing = tag }
                Button("Delete", systemImage: "trash", role: .destructive) { deleting = tag }
            }
        }
        .rows()
        .overlay { if tags.isEmpty { ContentUnavailableView("No Tags", systemImage: "tag", description: Text("Tag a post to see it here.")) } }
        .navigationTitle("Tags")
        .toolbar {
            NavigationLink(value: Route.suggestedTags) { Label("Suggested Tags", systemImage: "sparkles") }
        }
        .refreshable { await account.loadFacets() }
        .sheet(item: $editing) { TagForm(tag: $0) }
        .confirmationDialog("Delete “\(deleting?.name ?? "")”?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { tag in
            Button("Delete Tag", role: .destructive) { Task { await account.delete(tag) } }
        } message: { tag in
            Text(tag.count == 0 ? "No posts have it." : "It comes off \(tag.count) \(tag.count == 1 ? "post" : "posts").")
        }
    }
}

/// One tag's name, colour and icon.
private struct TagForm: View {
    let tag: Facets.Tag
    @State private var draft: Facets.Tag
    @Environment(Account.self) private var account
    @Environment(\.dismiss) private var dismiss

    init(tag: Facets.Tag) {
        self.tag = tag
        _draft = State(initialValue: tag)
    }

    private var name: String { draft.name.trimmingCharacters(in: .whitespaces) }
    /// The server refuses a rename onto another tag; a change of case is the same tag.
    private var taken: Bool {
        account.facets?.tags.contains { $0.name.caseInsensitiveCompare(tag.name) != .orderedSame && $0.name.caseInsensitiveCompare(name) == .orderedSame } == true
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name", text: $draft.name).textInputAutocapitalization(.never)
                } footer: {
                    if taken { Text("A tag with that name already exists.").bookmarkioFont(.footnote).foregroundStyle(.red) }
                }
                Section("Colour") {
                    grid(Facets.Tag.colors.map(\.key), picked: draft.color) { draft.color = $0 } label: { color in
                        Image(systemName: "circle.fill").foregroundStyle(Color(Facets.Tag.colors.first { $0.key == color }!.value))
                    }
                }
                Section("Icon") {
                    grid(Facets.Tag.icons.map(\.key), picked: draft.icon) { draft.icon = draft.icon == $0 ? nil : $0 } label: { icon in
                        Image(systemName: Facets.Tag.icons.first { $0.key == icon }!.value)
                    }
                }
            }
            .rows()
            .navigationTitle("Edit Tag")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction) }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        Task { await account.save(tag, as: name, color: draft.color, icon: draft.icon) }
                        dismiss()
                    }
                    .disabled(name.isEmpty || taken)
                }
            }
        }
    }

    private func grid(_ values: [String], picked: String?, pick: @escaping (String) -> Void, @ViewBuilder label: @escaping (String) -> some View) -> some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 44))], spacing: 8) {
            ForEach(values, id: \.self) { value in
                Button { pick(value) } label: {
                    label(value)
                        .font(.title3)
                        .frame(width: 44, height: 44)
                        .background(picked == value ? AnyShapeStyle(.fill.secondary) : AnyShapeStyle(.clear), in: .circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(value.replacingOccurrences(of: "-", with: " "))
                .accessibilityAddTraits(picked == value ? .isSelected : [])
            }
        }
    }
}
