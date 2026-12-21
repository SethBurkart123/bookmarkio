import SwiftUI

/// Saving a link by hand: the address, with tags and a note if wanted. The share sheet does the same from other apps.
struct AddBookmarkSheet: View {
    @State private var address = ""
    @State private var tags = ""
    @State private var note = ""
    @State private var saving = false
    @State private var error: String?
    @FocusState private var focused: Bool
    @Environment(AppModel.self) private var model
    @Environment(\.client) private var client
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("https://", text: $address, axis: .vertical)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focused)
                    PasteButton(payloadType: URL.self) { urls in
                        if let url = urls.first { address = url.absoluteString }
                    }
                    .labelStyle(.titleAndIcon)
                } header: {
                    Text("Link")
                } footer: {
                    if let error { Text(error).foregroundStyle(.red) }
                }
                Section("Tags") {
                    TextField("Comma separated", text: $tags)
                        .textInputAutocapitalization(.never)
                }
                Section("Note") {
                    TextField("Optional", text: $note, axis: .vertical).lineLimit(3...8)
                }
            }
            .bookmarkioFont(.body)
            .navigationTitle("Add Bookmark")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() } else { Button("Save", action: save).disabled(link == nil) }
                }
            }
            .onAppear { focused = true }
        }
        .presentationDetents([.medium, .large])
    }

    private var link: URL? {
        var text = address.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.contains("://") { text = "https://" + text }
        guard let url = URL(string: text), ["http", "https"].contains(url.scheme), url.host()?.contains(".") == true else { return nil }
        return url
    }

    private func save() {
        guard let client, let link else { return }
        saving = true
        error = nil
        var body: [String: Any] = ["url": link.absoluteString]
        let tagList = tags.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        if !tagList.isEmpty { body["tags"] = tagList }
        if !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { body["note"] = note }
        Task { [body] in
            defer { saving = false }
            do {
                let _: Bookmark = try await client.send("POST", "/api/bookmarks", json: body)
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                model.libraryVersion += 1
                await model.loadFacets()
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
