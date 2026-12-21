import SwiftUI
import UIKit

/// The iPad sidebar's "…" menu, as Files has: its actions, then the system's Edit Sidebar. SwiftUI has no API for it,
/// so this sets it on the tab bar controller SwiftUI made for the TabView in this window.
struct SidebarMenu: UIViewRepresentable {
    let actions: [UIAction]

    func makeUIView(context: Context) -> Finder { Finder() }
    func updateUIView(_ view: Finder, context: Context) { view.actions = actions }

    final class Finder: UIView {
        var actions: [UIAction] = []

        override func didMoveToWindow() {
            super.didMoveToWindow()
            // The TabView's controller joins the window after this view does.
            DispatchQueue.main.async { [weak self] in
                guard #available(iOS 18.2, *), let self, let tabs = self.window?.rootViewController?.descendant(UITabBarController.self) else { return }
                tabs.sidebar.navigationOverflowItems = UIDeferredMenuElement.uncached { [weak self] done in done(self?.actions ?? []) }
            }
        }
    }
}

private extension UIViewController {
    func descendant<T: UIViewController>(_ type: T.Type) -> T? {
        self as? T ?? children.lazy.compactMap { $0.descendant(type) }.first
    }
}
