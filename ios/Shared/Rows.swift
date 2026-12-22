import SwiftUI

extension View {
    /// How every list and form in the app sets its rows: Inter at body size, icons in one column, and on an iPad no
    /// wider than is easy to read across.
    func rows() -> some View { modifier(Rows()) }
}

private struct Rows: ViewModifier {
    @State private var leading: CGFloat?
    @State private var trailing: CGFloat?

    func body(content: Content) -> some View {
        content
            .bookmarkioFont(.body)
            .labelStyle(RowLabelStyle())
            .onGeometryChange(for: [CGFloat?].self) { proxy in
                let spare = (proxy.size.width - 680) / 2
                // The scroll view goes on under the sidebar, and counts its margins from there.
                return spare > 40 ? [proxy.safeAreaInsets.leading + spare, proxy.safeAreaInsets.trailing + spare] : [nil, nil]
            } action: { margins in (leading, trailing) = (margins[0], margins[1]) }
            .contentMargins(.leading, leading, for: .scrollContent)
            .contentMargins(.trailing, trailing, for: .scrollContent)
    }
}

extension View {
    /// Apple's smallest comfortable touch: 44 points each way. Goes on a button's label, which is what takes the tap.
    func touchTarget() -> some View { frame(minWidth: 44, minHeight: 44).contentShape(.rect) }
}

/// A row's icon in a column that grows with its words, so those start at the same place in every row, as do the lines between.
/// A LabeledContent puts its own style on the label inside it, so that one names this again.
struct RowLabelStyle: LabelStyle {
    @ScaledMetric(relativeTo: .body) private var column = 28

    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 12) {
            configuration.icon.imageScale(.medium).frame(width: column)
            configuration.title.alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
        }
    }
}
