import SwiftUI

/// "Forgot password?": the server mails a link to the account's address.
struct ForgotPasswordView: View {
    let server: URL
    @State var email: String
    @State private var sent = false

    var body: some View {
        Form {
            Section {
                TextField("Email", text: $email)
                    .keyboardType(.emailAddress)
                    .textContentType(.username)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
            } footer: {
                Text(sent ? "If that email has an account here, a reset link is on its way. It works for 30 minutes." : "We'll send a link to choose a new password.").bookmarkioFont(.footnote)
            }
            SubmitSection(title: "Send Reset Link", ready: email.contains("@")) {
                try await BookmarkioClient.requestPasswordReset(server: server, email: email.trimmingCharacters(in: .whitespaces))
                sent = true
            }
        }
        .rows()
        .navigationTitle("Forgot Password")
    }
}

/// What a bookmarkio://reset link opens. It names the server, since the new password goes there.
struct ResetPasswordView: View {
    let server: URL
    let token: String
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var password = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    SecureField("New password, 10 characters or more", text: $password)
                        .textContentType(.newPassword)
                } header: {
                    Text(ServerAddress.display(server))
                } footer: {
                    Text("Every device signed in to this account is signed out.").bookmarkioFont(.footnote)
                }
                SubmitSection(title: "Change Password", ready: password.count >= 10) {
                    try await BookmarkioClient.resetPassword(server: server, token: token, newPassword: password)
                    dismiss()
                    model.alert = ("Password changed", "Sign in with your new password.")
                }
            }
            .rows()
            .navigationTitle("Reset Password")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
    }
}
