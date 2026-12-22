import SwiftUI

/// Connecting to a server: the desktop app with sync turned on, or the standalone sync server. Both answer the same way.
struct ConnectFlow: View {
    @State private var path: [Step] = []

    enum Step: Hashable {
        case server
        case account(URL, ServerInfo)
    }

    var body: some View {
        NavigationStack(path: $path) {
            Welcome { path.append(.server) }
                .navigationDestination(for: Step.self) { step in
                    switch step {
                    case .server:
                        ServerStep { url, info in path.append(.account(url, info)) }
                    case let .account(url, info):
                        AccountStep(server: url, info: info)
                    }
                }
        }
    }
}

private struct Welcome: View {
    let next: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            Spacer()
            BrandMark()
                .fill(.primary)
                .frame(width: 76, height: 76)
                .padding(.bottom, 28)
            Text("Bookmarkio")
                .bookmarkioFont(.largeTitle, weight: .display)
            Text("Your saved internet, archived and searchable, now on your \(UIDevice.current.model).")
                .bookmarkioFont(.body)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.top, 10)
                .padding(.horizontal, 40)
            Spacer()
            Spacer()
            Button(action: next) {
                Text("Connect to Your Server")
                    .bookmarkioFont(.headline, weight: .semibold)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .padding(.horizontal, 24)
            Text("Use the Bookmarkio app on your computer with sync turned on, or the standalone sync server.")
                .bookmarkioFont(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 36)
                .padding(.top, 14)
                .padding(.bottom, 24)
        }
        .frame(maxWidth: 480) // the phone's layout, centred on an iPad
        .toolbar(.hidden, for: .navigationBar)
    }
}

private struct ServerStep: View {
    let next: (URL, ServerInfo) -> Void
    @AppStorage("lastServer") private var address = ""
    @State private var checking: Task<Void, Never>?
    @State private var error: String?
    @FocusState private var focused: Bool

    var body: some View {
        Form {
            Section {
                TextField("my-mac or 100.101.102.103", text: $address)
                    .keyboardType(.URL)
                    .textContentType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.continue)
                    .focused($focused)
                    .onSubmit(check)
                    .bookmarkioFont(.body)
            } header: {
                Text("Server address")
            } footer: {
                if let error {
                    Text(error).foregroundStyle(.red)
                } else {
                    Text("Your computer's name or its Tailscale address. Without a port, 4786 is tried.")
                }
            }
        }
        .navigationTitle("Your Server")
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if checking != nil {
                    ProgressView()
                } else {
                    Button("Next", action: check).disabled(address.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
        .onAppear { focused = true }
        .onDisappear { checking?.cancel() } // an answer that comes after going back opens nothing
    }

    private func check() {
        guard checking == nil else { return }
        error = nil
        checking = Task {
            defer { checking = nil }
            do {
                let (url, info) = try await BookmarkioClient.probe(address)
                if !Task.isCancelled { next(url, info) }
            } catch {
                if !Task.isCancelled { self.error = error.localizedDescription }
            }
        }
    }
}

private struct AccountStep: View {
    let server: URL
    let info: ServerInfo
    @Environment(AppModel.self) private var model
    @State private var creating: Bool
    @State private var name = ""
    @State private var invite = ""
    @State private var email = ""
    @State private var password = ""
    @State private var busy = false
    @State private var error: String?
    @FocusState private var field: Field?
    enum Field { case name, email, password, invite }

    init(server: URL, info: ServerInfo) {
        self.server = server
        self.info = info
        // A new server's first account is its admin, so there is nothing to sign in to yet.
        _creating = State(initialValue: info.firstRun == true)
    }

    var body: some View {
        Form {
            if info.firstRun == true {
                Section {
                    Label("This server is new. The account you create runs it: you can invite people from Settings.", systemImage: "person.badge.key")
                        .bookmarkioFont(.subheadline)
                        .foregroundStyle(.secondary)
                }
            } else if info.registrationOpen {
                Section {
                    Picker("Account", selection: $creating) {
                        Text("Sign In").tag(false)
                        Text("Create Account").tag(true)
                    }
                    .pickerStyle(.segmented)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                }
            }
            Section {
                if creating {
                    TextField("Name", text: $name)
                        .textContentType(.name)
                        .focused($field, equals: .name)
                        .submitLabel(.next)
                        .onSubmit { field = .email }
                }
                TextField("Email", text: $email)
                    .keyboardType(.emailAddress)
                    .textContentType(.username)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .focused($field, equals: .email)
                    .submitLabel(.next)
                    .onSubmit { field = .password }
                SecureField(creating ? "Password, 10 characters or more" : "Password", text: $password)
                    .textContentType(creating ? .newPassword : .password)
                    .focused($field, equals: .password)
                    .submitLabel(creating && info.inviteRequired ? .next : .go)
                    .onSubmit { if creating && info.inviteRequired { field = .invite } else { submit() } }
                if creating && info.inviteRequired {
                    TextField("Invite code", text: $invite)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .focused($field, equals: .invite)
                        .submitLabel(.go)
                        .onSubmit(submit)
                }
            } header: {
                Text(info.name.map { "\($0) · \(ServerAddress.display(server))" } ?? ServerAddress.display(server))
            } footer: {
                if let error {
                    Text(error).foregroundStyle(.red)
                } else if creating && info.inviteRequired {
                    Text("This server takes new people by invitation. Ask its admin for a code.")
                }
            }
            .bookmarkioFont(.body)
            Section {
                Button(action: submit) {
                    HStack {
                        Spacer()
                        if busy { ProgressView() } else { Text(creating ? "Create Account" : "Sign In").bookmarkioFont(.body, weight: .semibold) }
                        Spacer()
                    }
                }
                .disabled(!ready || busy)
            }
        }
        .navigationTitle(creating ? "Create Account" : "Sign In")
        .onAppear { field = creating ? .name : .email }
    }

    private var ready: Bool {
        email.contains("@") && (creating ? password.count >= 10 && (!info.inviteRequired || !invite.isEmpty) : !password.isEmpty)
    }

    private func submit() {
        guard ready, !busy else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                let account = try await BookmarkioClient.signIn(
                    server: server, email: email.trimmingCharacters(in: .whitespaces), password: password, register: creating,
                    name: name.trimmingCharacters(in: .whitespaces), invite: invite.trimmingCharacters(in: .whitespaces), device: UIDevice.current.name)
                try model.signedIn(server: server, as: account)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
