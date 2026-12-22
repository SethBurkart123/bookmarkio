import SwiftUI
import UIKit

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
