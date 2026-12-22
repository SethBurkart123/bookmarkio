import SwiftUI

/// A form's button: busy while it works, with the server's own words under it when it refuses. A refused password is
/// also a 401, so these errors stay here and never reach `Account.report`, which would sign out.
struct SubmitSection: View {
    let title: String
    var role: ButtonRole?
    let ready: Bool
    let action: () async throws -> Void
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        Section {
            Button(role: role, action: submit) {
                HStack {
                    Spacer()
                    if busy { ProgressView() } else { Text(title).bookmarkioFont(.body, weight: .semibold) }
                    Spacer()
                }
            }
            .disabled(!ready || busy)
        } footer: {
            if let error { Text(error).bookmarkioFont(.footnote).foregroundStyle(.red) }
        }
    }

    private func submit() {
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do { try await action() } catch { self.error = error.localizedDescription }
        }
    }
}
