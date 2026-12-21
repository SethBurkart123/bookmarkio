import SwiftUI

/// The folded ribbon from brand/final/mark.svg, drawn in the current foreground colour.
struct BrandMark: Shape {
    func path(in rect: CGRect) -> Path {
        let s = min(rect.width, rect.height) / 120
        let o = CGPoint(x: rect.midX - 60 * s, y: rect.midY - 60 * s)
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: o.x + x * s, y: o.y + y * s) }
        var path = Path()
        path.move(to: p(34, 14)); path.addLine(to: p(86, 14)); path.addLine(to: p(86, 22)); path.addLine(to: p(34, 38)); path.closeSubpath()
        path.move(to: p(34, 43)); path.addLine(to: p(86, 27)); path.addLine(to: p(86, 100)); path.addLine(to: p(60, 82)); path.addLine(to: p(34, 100)); path.closeSubpath()
        return path
    }
}
