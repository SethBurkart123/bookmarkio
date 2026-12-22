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

        /// The weight under Settings' Bold Text, which iOS applies to its own font only.
        var bolder: Weight {
            switch self {
            case .regular: .semibold
            case .medium, .semibold: .bold
            case .bold, .display: self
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
        modifier(BookmarkioFont(style: style, weight: weight))
    }
}

private struct BookmarkioFont: ViewModifier {
    let style: Font.TextStyle
    let weight: Theme.Weight
    @Environment(\.legibilityWeight) private var legibility

    func body(content: Content) -> some View {
        content.font(Theme.font(style, weight: legibility == .bold ? weight.bolder : weight))
    }
}
