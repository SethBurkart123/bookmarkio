import SwiftUI

/// The signed-in account's password, and deleting it.
struct AccountView: View {
    @Environment(AppModel.self) private var model
    @Environment(Account.self) private var account
    @State private var password = ""
    @State private var newPassword = ""

    var body: some View {
        Form {
            Section {
                SecureField("Current password", text: $password)
                    .textContentType(.password)
                SecureField("New password, 10 characters or more", text: $newPassword)
                    .textContentType(.newPassword)
            } header: {
                Text("Change Password")
            } footer: {
                Text("Your other devices are signed out.").bookmarkioFont(.footnote)
            }
            SubmitSection(title: "Change Password", ready: !password.isEmpty && newPassword.count >= 10) {
                try await model.changePassword(password, to: newPassword)
            }
            Section {
                NavigationLink {
                    DeleteAccountView()
                } label: {
                    Text("Delete Account").foregroundStyle(.red)
                }
            }
        }
        .rows()
        .navigationTitle(account.client.email)
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct DeleteAccountView: View {
    @Environment(AppModel.self) private var model
    @Environment(Account.self) private var account
    @State private var password = ""

    var body: some View {
        Form {
            Section {
                SecureField("Password", text: $password)
                    .textContentType(.password)
            } header: {
                Text("Confirm with your password")
            } footer: {
                Text("Your account, your library and your pages are deleted from \(ServerAddress.display(account.client.server)). This can't be undone.").bookmarkioFont(.footnote)
            }
            SubmitSection(title: "Delete Account", role: .destructive, ready: !password.isEmpty) {
                try await model.deleteAccount(password: password)
            }
        }
        .rows()
        .navigationTitle("Delete Account")
        .navigationBarTitleDisplayMode(.inline)
    }
}
