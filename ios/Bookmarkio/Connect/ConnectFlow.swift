import AVFoundation
import SwiftUI

/// Connecting to a server: the desktop app with sync turned on, or the standalone sync server. Both answer the same way.
struct ConnectFlow: View {
    @State private var path: [Step] = []

    enum Step: Hashable {
        case server
        case account(URL, ServerInfo, invite: String)
    }

    var body: some View {
        NavigationStack(path: $path) {
            Welcome { path.append(.server) }
                .navigationDestination(for: Step.self) { step in
                    Group {
                        switch step {
                        case .server:
                            ServerStep { url, info, invite in path = [.server, .account(url, info, invite: invite)] }
                        case let .account(url, info, invite):
                            AccountStep(server: url, info: info, invite: invite)
                        }
                    }
                    // A form as wide as an iPad is hard to read across.
                    .frame(maxWidth: 640)
                    .frame(maxWidth: .infinity)
                    .background(Color(.systemGroupedBackground))
                }
        }
        // ServerStep takes the link from here.
        .onChange(of: Launch.shared.link, initial: true) {
            if case .connect = Launch.shared.link { path = [.server] }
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
    let next: (URL, ServerInfo, _ invite: String) -> Void
    @AppStorage("lastServer") private var address = ""
    @State private var discovery = Discovery()
    @State private var scanning = false
    @State private var checking: Task<Void, Never>?
    @State private var error: String?

    var body: some View {
        Form {
            Section("On this network") {
                ForEach(discovery.servers) { server in
                    Button { connect(server.url.absoluteString) } label: {
                        Label {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(server.name).bookmarkioFont(.body, weight: .medium).foregroundStyle(.primary)
                                Text(ServerAddress.display(server.url)).bookmarkioFont(.footnote).foregroundStyle(.secondary)
                            }
                        } icon: {
                            Image(systemName: "desktopcomputer")
                        }
                    }
                }
                if discovery.servers.isEmpty {
                    HStack(spacing: 10) {
                        ProgressView()
                        Text("Looking for servers…").foregroundStyle(.secondary)
                    }
                }
            }
            if QRScanner.isOffered {
                Section {
                    Button("Scan QR Code", systemImage: "qrcode.viewfinder", action: scan)
                } footer: {
                    Text("On your computer, open Bookmarkio's Settings, then Devices.")
                }
            }
            Section {
                TextField("my-mac or 100.101.102.103", text: $address)
                    .keyboardType(.URL)
                    .textContentType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.continue)
                    .onSubmit { connect(address) }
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
        .bookmarkioFont(.body)
        .navigationTitle("Your Server")
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                if checking != nil {
                    ProgressView()
                } else {
                    Button("Next") { connect(address) }.disabled(address.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
        .sheet(isPresented: $scanning) {
            NavigationStack {
                QRScanner { link in
                    scanning = false
                    Launch.shared.link = link
                }
                .ignoresSafeArea()
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { scanning = false } }
                }
            }
        }
        .onChange(of: Launch.shared.link, initial: true) {
            guard case let .connect(server, invite) = Launch.shared.link else { return }
            Launch.shared.link = nil
            address = server
            checking?.cancel() // the link wins over an address still being tried
            checking = nil
            connect(server, invite: invite)
        }
        .onAppear { discovery.start() }
        .onDisappear {
            discovery.stop()
            checking?.cancel() // an answer that comes after going back opens nothing
            checking = nil
        }
    }

    private func scan() {
        Task { scanning = await AVCaptureDevice.requestAccess(for: .video) }
    }

    private func connect(_ address: String, invite: String = "") {
        guard checking == nil else { return }
        error = nil
        checking = Task {
            do {
                let (url, info) = try await BookmarkioClient.probe(address)
                if !Task.isCancelled { next(url, info, invite) }
            } catch {
                if !Task.isCancelled { self.error = error.localizedDescription }
            }
            if !Task.isCancelled { checking = nil }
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
    @State private var canReset = false
    @FocusState private var field: Field?
    enum Field { case name, email, password, invite }

    init(server: URL, info: ServerInfo, invite: String) {
        self.server = server
        self.info = info
        _invite = State(initialValue: invite)
        // A new server's first account is its admin, so there is nothing to sign in to yet. An invite is for a new one.
        _creating = State(initialValue: info.firstRun == true || (!invite.isEmpty && info.registrationOpen))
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
            if !creating && canReset {
                NavigationLink("Forgot Password?") { ForgotPasswordView(server: server, email: email) }
                    .bookmarkioFont(.body)
            }
        }
        .navigationTitle(creating ? "Create Account" : "Sign In")
        .onAppear { field = creating ? .name : .email }
        .task { canReset = await BookmarkioClient.passwordResetEnabled(server: server) }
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
