import SwiftUI
import UIKit

/// An image from a post: a file saved on the server (fetched with this account's session), a link, or inline data.
struct RemoteImage: View {
    let reference: String
    /// YouTube's thumbnails are 4:3 with black bars above and below a 16:9 picture.
    var hidesBars = false
    @Environment(Account.self) private var account
    @State private var image: UIImage?

    private static let cache = NSCache<NSString, UIImage>()

    var body: some View {
        ZStack {
            Rectangle().fill(.quaternary)
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
                    .scaleEffect(hidesBars && image.size.width < image.size.height * 1.4 ? 4 / 3 : 1)
                    .transition(.opacity)
            }
        }
        .task(id: reference) {
            if let cached = Self.cache.object(forKey: reference as NSString) { image = cached; return }
            image = nil // what it showed before was another picture
            guard let data = try? await account.store.data(for: reference) else { return }
            // Decoded off the main thread, at thumbnail size: a 4K wallpaper is not drawn in a 64-point square.
            let thumbnail = await Task.detached(priority: .utility) { UIImage(data: data)?.preparingThumbnail(of: CGSize(width: 360, height: 360)) }.value
            guard let thumbnail else { return }
            Self.cache.setObject(thumbnail, forKey: reference as NSString)
            withAnimation(.easeOut(duration: 0.2)) { image = thumbnail }
        }
    }
}

extension Date {
    /// "2h", "Yesterday", "Mar 4": short enough for a list row's corner.
    var listStamp: String {
        let seconds = -timeIntervalSinceNow
        if seconds < 60 { return "Now" }
        if seconds < 3600 { return "\(Int(seconds / 60))m" }
        if seconds < 86400 { return "\(Int(seconds / 3600))h" }
        if Calendar.current.isDateInYesterday(self) { return "Yesterday" }
        if seconds < 6 * 86400 { return formatted(.dateTime.weekday(.wide)) }
        if Calendar.current.isDate(self, equalTo: .now, toGranularity: .year) { return formatted(.dateTime.month(.abbreviated).day()) }
        return formatted(.dateTime.month(.abbreviated).day().year())
    }
}
