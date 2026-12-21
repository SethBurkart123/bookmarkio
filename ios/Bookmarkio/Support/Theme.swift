import SwiftUI
import UIKit

/// Bookmarkio's type and colour on top of iOS's own components: Inter for text, as on desktop, in the system's sizes
/// so Dynamic Type still works, and the brand blue as the tint.
enum Theme {
    /// --brand in ui/index.css (Tailwind blue-600).
    static let brand = Color(red: 37 / 255, green: 99 / 255, blue: 235 / 255)

    static func font(_ style: Font.TextStyle, weight: Weight = .regular) -> Font {
        .custom(weight.postScriptName, size: size(style), relativeTo: style)
    }

    enum Weight {
        case regular, medium, semibold, bold, display
        var postScriptName: String {
            switch self {
            case .regular: "Inter-Regular"
            case .medium: "Inter-Medium"
            case .semibold: "Inter-SemiBold"
            case .bold: "Inter-Bold"
            case .display: "Inter-DisplayBold"
            }
        }
    }

    /// The default (Large) sizes of iOS's text styles.
    private static func size(_ style: Font.TextStyle) -> CGFloat {
        switch style {
        case .largeTitle: 34
        case .title: 28
        case .title2: 22
        case .title3: 20
        case .headline: 17
        case .body: 17
        case .callout: 16
        case .subheadline: 15
        case .footnote: 13
        case .caption: 12
        case .caption2: 11
        default: 17
        }
    }

    /// Navigation bar titles in Inter too, the large ones in its display cut.
    @MainActor static func registerAppearance() {
        let metrics = UIFontMetrics(forTextStyle: .largeTitle)
        let inline = UIFontMetrics(forTextStyle: .headline)
        let appearance = UINavigationBar.appearance()
        if let large = UIFont(name: Weight.display.postScriptName, size: 34) {
            appearance.largeTitleTextAttributes = [.font: metrics.scaledFont(for: large)]
        }
        if let small = UIFont(name: Weight.semibold.postScriptName, size: 17) {
            appearance.titleTextAttributes = [.font: inline.scaledFont(for: small)]
        }
    }
}

extension View {
    func bookmarkioFont(_ style: Font.TextStyle, weight: Theme.Weight = .regular) -> some View {
        font(Theme.font(style, weight: weight))
    }
}

/// A platform's mark: its initial on a colour picked from its id, so every platform keeps the same colour.
struct PlatformBadge: View {
    let plugin: String
    let name: String
    var size: CGFloat = 20

    private static let palette: [Color] = [.red, .orange, .yellow, .green, .teal, .blue, .indigo, .purple, .pink, .brown]
    private var color: Color {
        switch plugin {
        case "youtube": .red
        case "reddit": .orange
        case "x", "bluesky", "threads": .primary
        case "web": .gray
        default: Self.palette[Int(plugin.unicodeScalars.reduce(UInt(0)) { $0 &* 31 &+ UInt($1.value) } % UInt(Self.palette.count))]
        }
    }
    static func symbol(_ plugin: String) -> String? {
        switch plugin {
        case "web": "link"
        case "youtube", "vimeo", "tiktok": "play.fill"
        case "reddit", "hackernews", "lobsters": "bubble.left.fill"
        case "github", "gitlab": "chevron.left.forwardslash.chevron.right"
        case "spotify", "soundcloud", "applemusic": "music.note"
        default: nil
        }
    }

    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
            .fill(color.opacity(plugin == "x" ? 1 : 0.9))
            .frame(width: size, height: size)
            .overlay {
                if let symbol = Self.symbol(plugin) {
                    Image(systemName: symbol).font(.system(size: size * 0.5, weight: .bold))
                } else {
                    Text(name.prefix(1).uppercased()).font(.system(size: size * 0.55, weight: .bold, design: .rounded))
                }
            }
            .foregroundStyle(plugin == "x" ? Color(uiColor: .systemBackground) : .white)
            .accessibilityHidden(true)
    }
}
