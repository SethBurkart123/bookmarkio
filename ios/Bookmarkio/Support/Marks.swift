import SwiftUI
import UIKit

extension Facets.Tag {
    /// The colours a tag can have (TAG_COLORS in src/contracts.ts), as iOS's own shades of them.
    static let colors: KeyValuePairs<String, UIColor> = [
        "red": .systemRed, "orange": .systemOrange, "yellow": .systemYellow, "green": .systemGreen, "teal": .systemTeal,
        "blue": .systemBlue, "purple": .systemPurple, "pink": .systemPink, "gray": .systemGray,
    ]

    var tint: UIColor? { Self.colors.first { $0.key == color }?.value }

    /// The icons a tag can wear: desktop's lucide names (what the server stores, ui/tags.tsx) and the SF Symbol for each.
    static let icons: KeyValuePairs = [
        "star": "star", "bookmark": "bookmark", "code": "chevron.left.forwardslash.chevron.right", "palette": "paintpalette",
        "rocket": "paperplane", "bug": "ladybug", "lightbulb": "lightbulb", "book-open": "book", "wrench": "wrench.adjustable",
        "sparkles": "sparkles", "flame": "flame", "heart": "heart", "zap": "bolt", "tag": "tag", "film": "film",
        "music": "music.note", "graduation-cap": "graduationcap", "briefcase": "briefcase", "gamepad-2": "gamecontroller",
        "cpu": "cpu", "brush": "paintbrush", "layout": "rectangle.3.group", "message-circle": "bubble", "globe": "globe",
    ]

    /// Its icon's symbol, if it has one desktop knows.
    var symbol: String? { Self.icons.first { $0.key == icon }?.value }

    /// Its icon in its colour, else its colour as a dot, the way Files marks tags; a ring until one is picked.
    var mark: Image {
        let name = symbol ?? (tint == nil ? "circle" : "circle.fill")
        let symbol = UIImage(systemName: name, withConfiguration: UIImage.SymbolConfiguration(scale: .small))!
            .withTintColor(tint ?? .systemGray, renderingMode: .alwaysOriginal)
        // Drawn into a bitmap: lists, menus and the sidebar recolour a symbol.
        let drawn = UIGraphicsImageRenderer(size: symbol.size).image { _ in symbol.draw(at: .zero) }
        return Image(uiImage: drawn.withRenderingMode(.alwaysOriginal))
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
