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
        let mark = UIImage(systemName: name, withConfiguration: UIImage.SymbolConfiguration(scale: symbol == nil ? .small : .medium))!
            .withTintColor(tint ?? .systemGray, renderingMode: .alwaysOriginal)
        return Image(uiImage: mark.inSymbolColumn) // a bitmap: lists, menus and the sidebar recolour a symbol
    }
}

/// A platform's mark as desktop draws it: its logo or favicon; a globe for the plain web, else its initial.
struct PlatformBadge: View {
    let plugin: String
    let name: String
    /// Grows with the text beside it.
    @ScaledMetric private var size: CGFloat
    @Environment(Account.self) private var account

    init(plugin: String, name: String, size: CGFloat) {
        self.plugin = plugin
        self.name = name
        _size = ScaledMetric(wrappedValue: size)
    }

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

    /// Centred in a space the same for every row of the sidebar, grown with the text, so the titles line up. The sidebar
    /// gives each symbol its own width, and a bitmap one size.
    var inSymbolColumn: UIImage {
        let scale = UIFontMetrics(forTextStyle: .body).scaledValue(for: 100) / 100
        let space = CGRect(x: 0, y: 0, width: 28 * scale, height: 22 * scale)
        return UIGraphicsImageRenderer(size: space.size).image { _ in
            draw(in: space.insetBy(dx: (space.width - size.width * scale) / 2, dy: (space.height - size.height * scale) / 2))
        }
        .withRenderingMode(renderingMode == .alwaysOriginal ? .alwaysOriginal : .alwaysTemplate)
    }
}
