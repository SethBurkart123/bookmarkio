import SwiftUI

/// Saving a link by hand: the address, with tags and a note if wanted. The share sheet does the same from other apps.
struct AddBookmarkSheet: View {
    @State private var address = ""
    @State private var tags = ""
    @State private var note = ""
    @State private var saving = false
    @State private var error: String?
    @FocusState private var focused: Bool
    @Environment(Account.self) private var account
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
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction) }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() } else { Button("Save", action: save).disabled(link == nil) }
                }
            }
            .onAppear { focused = true }
        }
        .presentationDetents([.medium, .large])
    }

    private var link: URL? {
        let text = address.trimmingCharacters(in: .whitespacesAndNewlines), whole = text.contains("://")
        guard let url = URL(string: whole ? text : "https://" + text), ["http", "https"].contains(url.scheme?.lowercased()), let host = url.host(), !host.isEmpty,
              whole || host.contains(".") else { return nil } // a bare word is only a host on a home network when written out: http://nas/wiki
        return url
    }

    private func save() {
        guard let link else { return }
        saving = true
        error = nil
        var body: [String: Any] = ["url": link.absoluteString]
        let tagList = tags.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        if !tagList.isEmpty { body["tags"] = tagList }
        if !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { body["note"] = note }
        Task { [body] in
            defer { saving = false }
            do {
                account.library.put(try await account.client.addBookmark(body))
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
