import CoreTransferable
import ImageIO
import SwiftUI
import UniformTypeIdentifiers

// Saving files as posts, from the share sheet and the Add sheet. They stay on disk from the picker to the server:
// the share extension is killed past about 120 MB of memory.

/// This app's own copy of a picked or shared file, under the name it's saved as.
struct PickedFile: Transferable, Identifiable {
    let url: URL
    var id: URL { url }
    var name: String { url.lastPathComponent }
    var size: Int { (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0 }

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .data) { try PickedFile(copying: $0.file) }
    }

    init(copying source: URL) throws {
        let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let type = UTType(filenameExtension: source.pathExtension) ?? .data
        var stem = source.deletingPathExtension().lastPathComponent
        // Photos names some of what it hands over by a random id.
        if UUID(uuidString: stem) != nil {
            stem = (type.conforms(to: .movie) ? "Video " : "Photo ") + Date.now.formatted(.verbatim("\(year: .defaultDigits)-\(month: .twoDigits)-\(day: .twoDigits) at \(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased)).\(minute: .twoDigits)", timeZone: .current, calendar: .current))
        }
        // The server shows these as they are; other pictures (HEIC, TIFF) go as JPEG. One it can't read (SVG) stays a file.
        let shown: [UTType] = [.jpeg, .png, .gif, .webP, UTType("public.avif")].compactMap { $0 }
        let jpeg = folder.appending(path: stem + ".jpg")
        if type.conforms(to: .image), !shown.contains(type), Self.writeJPEG(of: source, to: jpeg) {
            url = jpeg
        } else {
            url = folder.appending(path: source.pathExtension.isEmpty ? stem : stem + "." + source.pathExtension)
            try FileManager.default.copyItem(at: source, to: url)
        }
    }

    func remove() { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }

    private static func writeJPEG(of source: URL, to target: URL) -> Bool {
        // shortcut: capped at 4096 px, so a 48 MP photo doesn't decode past the extension's memory; raise it if the app alone converts.
        let options = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 4096] as CFDictionary
        guard let image = CGImageSourceCreateWithURL(source as CFURL, nil),
              let pixels = CGImageSourceCreateThumbnailAtIndex(image, 0, options),
              let out = CGImageDestinationCreateWithURL(target as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { return false }
        CGImageDestinationAddImage(out, pixels, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
        return CGImageDestinationFinalize(out)
    }
}

/// The files waiting to go, sent one request at a time so one refusal doesn't lose the rest. What didn't go stays
/// listed with why, and sending again retries just those.
@MainActor @Observable
final class Upload {
    var files: [PickedFile] = []
    /// The file going now and how much of it has gone; nil when nothing is being sent.
    private(set) var sending: (name: String, sent: Double)?
    private(set) var failures: [String] = []

    /// Returns the error that stopped it early (signed out, server unreachable), for the caller to explain.
    @discardableResult
    func send(with client: BookmarkioClient, tags: String, note: String, saved: (Bookmark) -> Void) async -> Error? {
        failures = []
        defer { sending = nil }
        for file in files {
            sending = (file.name, 0)
            do {
                let posts = try await client.upload(file.url, tags: tags, note: note) { sent in
                    Task { @MainActor in if self.sending?.name == file.name { self.sending?.sent = sent } }
                }
                posts.forEach(saved)
                remove(file)
            } catch {
                if error.isCancelled { return error }
                let why = error.localizedDescription
                failures.append(why.contains(file.name) ? why : "\(file.name): \(why)")
                if error.isUnreachable || (error as? ServerError)?.signedOut == true { return error }
            }
        }
        return nil
    }

    func remove(_ file: PickedFile) {
        file.remove()
        files.removeAll { $0.id == file.id }
    }

    func clear() { files.forEach(remove) }
}

/// The picked files in a Form: each with its size, swiped away if unwanted, then progress and what failed.
struct UploadSection: View {
    let upload: Upload

    var body: some View {
        if !upload.files.isEmpty || !upload.failures.isEmpty {
            Section {
                ForEach(upload.files) { file in
                    LabeledContent {
                        Text(file.size.formatted(.byteCount(style: .file)))
                    } label: {
                        Text(file.name).lineLimit(1).truncationMode(.middle)
                    }
                }
                .onDelete { offsets in offsets.map { upload.files[$0] }.forEach(upload.remove) }
                .deleteDisabled(upload.sending != nil)
                if let sending = upload.sending {
                    ProgressView(value: sending.sent) { Text("Uploading \(sending.name)").lineLimit(1).truncationMode(.middle) }
                }
            } header: {
                Text("Files")
            } footer: {
                if !upload.failures.isEmpty { Text(upload.failures.joined(separator: "\n")).bookmarkioFont(.footnote).foregroundStyle(.red) }
            }
        }
    }
}
