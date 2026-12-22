import AppIntents

/// Opens the app ready to save a link: a control for Control Center, the Lock Screen and the Action button, and a shortcut.
/// The widget builds this file too, and the system runs it in the app.
struct AddLinkIntent: AppIntent {
    static let title: LocalizedStringResource = "Add Link"
    static let description = IntentDescription("Opens Bookmarkio with the sheet for saving a link.")
    static let openAppWhenRun = true

    @MainActor func perform() async throws -> some IntentResult {
        Launch.shared.link = .addLink
        return .result()
    }
}

/// A link not yet acted on. Whoever acts on it clears it: RootView; MainTabs, once an account is signed in; ConnectFlow; OpensLinks.
@MainActor @Observable
final class Launch {
    static let shared = Launch()
    var link: AppLink?
}
