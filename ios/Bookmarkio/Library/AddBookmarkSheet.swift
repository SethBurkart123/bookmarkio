import PhotosUI
import SwiftUI

/// Saving by hand: a link's address, or files and photos, with tags and a note if wanted. The share sheet does the same
/// from other apps.
struct AddBookmarkSheet: View {
    @State private var address = ""
    @State private var tags = ""
    @State private var note = ""
    @State private var saving = false
    @State private var error: String?
    @State private var upload = Upload()
    @State private var choosingFiles = false
    @State private var photos: [PhotosPickerItem] = []
    @State private var sending: Task<Void, Never>?
    @FocusState private var focused: Bool
    @Environment(Account.self) private var account
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                if upload.files.isEmpty {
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
                    }
                }
                UploadSection(upload: upload)
                Section {
                    Button("Choose Files", systemImage: "folder") { choosingFiles = true }
                    PhotosPicker(selection: $photos, matching: .any(of: [.images, .videos]), preferredItemEncoding: .compatible) {
                        Label("Photo Library", systemImage: "photo.on.rectangle")
                    }
                } footer: {
                    if let error { Text(error).bookmarkioFont(.footnote).foregroundStyle(.red) }
                }
                Section("Tags") {
                    TextField("Comma separated", text: $tags)
                        .textInputAutocapitalization(.never)
                }
                Section("Note") {
                    TextField("Optional", text: $note, axis: .vertical).lineLimit(3...8)
                }
            }
            .rows()
            .navigationTitle("Add Bookmark")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction) }
                ToolbarItem(placement: .confirmationAction) {
                    if saving { ProgressView() } else { Button("Save", action: save).disabled(link == nil && upload.files.isEmpty) }
                }
            }
            .onAppear { focused = true }
            .fileImporter(isPresented: $choosingFiles, allowedContentTypes: [.data], allowsMultipleSelection: true) { result in
                add { try result.get().map { url in
                    let scoped = url.startAccessingSecurityScopedResource()
                    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                    return try PickedFile(copying: url)
                } }
            }
            .onChange(of: photos) { _, picked in
                guard !picked.isEmpty else { return }
                photos = []
                add {
                    var files: [PickedFile] = []
                    for item in picked {
                        if let file = try await item.loadTransferable(type: PickedFile.self) { files.append(file) }
                    }
                    return files
                }
            }
            .onDisappear {
                sending?.cancel()
                upload.clear()
            }
        }
        .presentationDetents([.medium, .large])
    }

    private var link: URL? {
        let text = address.trimmingCharacters(in: .whitespacesAndNewlines), whole = text.contains("://")
        guard let url = URL(string: whole ? text : "https://" + text), ["http", "https"].contains(url.scheme?.lowercased()), let host = url.host(), !host.isEmpty,
              whole || host.contains(".") else { return nil } // a bare word is only a host on a home network when written out: http://nas/wiki
        return url
    }

    /// Copying a long video or fetching one from iCloud takes a while, so Save waits for it.
    private func add(_ files: @escaping () async throws -> [PickedFile]) {
        saving = true
        Task {
            defer { saving = false }
            do { upload.files += try await files() } catch { self.error = error.localizedDescription }
        }
    }

    private func save() {
        saving = true
        error = nil
        if !upload.files.isEmpty {
            sending = Task {
                defer { saving = false }
                // The sheet lists what failed itself: an alert would close it. A signed-out account still has to leave.
                let stopped = await upload.send(with: account.client, tags: tags, note: note, saved: account.library.put)
                if let stopped, (stopped as? ServerError)?.signedOut == true { account.report(stopped) }
                if upload.files.isEmpty { saved() }
            }
            return
        }
        guard let link else { return }
        Task {
            defer { saving = false }
            do {
                account.library.put(try await account.client.addBookmark(link, tags: tags, note: note))
                saved()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func saved() {
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        dismiss()
    }
}
