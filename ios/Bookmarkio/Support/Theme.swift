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
extension Facets.Tag {
    /// The colour picked for it on desktop, as iOS's own shade of it.
    var tint: UIColor? {
        switch color {
        case "red": .systemRed
        case "orange": .systemOrange
        case "yellow": .systemYellow
        case "green": .systemGreen
        case "teal": .systemTeal
        case "blue": .systemBlue
        case "purple": .systemPurple
        case "pink": .systemPink
        case "gray": .systemGray
        default: nil
        }
    }

    /// Its colour as a dot, the way Files marks tags; a ring until one is picked.
    var mark: Image {
        let dot = UIImage(systemName: tint == nil ? "circle" : "circle.fill", withConfiguration: UIImage.SymbolConfiguration(scale: .small))!
        return Image(uiImage: dot.withTintColor(tint ?? .secondaryLabel, renderingMode: .alwaysOriginal)).renderingMode(.original)
    }
}

/// A platform's mark as desktop draws it: its logo or favicon; a globe for the plain web, else its initial.
struct PlatformBadge: View {
    let plugin: String
    let name: String
    var size: CGFloat = 20
    @Environment(Account.self) private var account

    var body: some View {
        Group {
            if let icon = account.icons[plugin] {
                Image(uiImage: icon).resizable()
            } else if plugin == "web" {
                Image(systemName: "globe").resizable()
            } else {
                RoundedRectangle(cornerRadius: size * 0.22, style: .continuous).fill(.quaternary)
                    .overlay { Text(name.prefix(1).uppercased()).font(.system(size: size * 0.6, weight: .semibold, design: .rounded)) }
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

extension UIImage {
    /// Desktop's logo for a host, or for the site it is part of: www.youtube.com wears youtube.com's. From ios/scripts/logos.ts.
    static func logo(host: String) -> UIImage? {
        var parts = host.split(separator: ".")
        while parts.count > 1 {
            if let image = UIImage(named: "logo " + parts.joined(separator: ".")) { return image }
            parts.removeFirst()
        }
        return nil
    }

    /// Centred in the column a symbol gets in the sidebar, so its title lines up with the other rows'.
    var inSymbolColumn: UIImage {
        UIGraphicsImageRenderer(size: CGSize(width: 28, height: size.height)).image { _ in draw(at: CGPoint(x: (28 - size.width) / 2, y: 0)) }
            .withRenderingMode(renderingMode)
    }
}
