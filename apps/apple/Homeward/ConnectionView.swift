import SwiftUI

struct ConnectionView: View {
    var server: URL?
    let connected: (Connection) -> Void
    @State private var address = ""
    @State private var token = ""
    @State private var checking = false
    @State private var error: String?
    @State private var joining: ServerCode?

    var body: some View {
        SettingsForm {
            #if os(iOS)
            if server == nil {
                Section {
                    ShareLink("Send Homeward to Your Mac", item: website)
                } header: {
                    Text("Start on your Mac")
                } footer: {
                    Text("Your agents run on your own computer. Set up Homeward there first.")
                }

                Section {
                    Link("Get Tailscale", destination: URL(string: "https://tailscale.com/download")!)
                } footer: {
                    Text("Tailscale connects this device to your Mac privately, wherever you are. Install it on both and sign in to the same account.")
                }
            }

            ScanCode(read: readCode)
            #endif

            Section {
                TextField("Address", text: serverAddress, prompt: Text(verbatim: "https://server.example.com"))
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    .keyboardType(.URL)
                    #endif
                    .autocorrectionDisabled()
                    .accessibilityLabel("Server address")
                SecureField("Access token", text: $token)
                    .privacySensitive()
                    .accessibilityLabel("Access token")
                    .onChange(of: token) { error = nil }
            } header: {
                Text("Server")
            } footer: {
                VStack(alignment: .leading, spacing: 8) {
                    if server != nil {
                        Text("Enter a token for this address. Homeward checks the connection before replacing your saved details.")
                    }
                    Text("Only connect to a server you trust. With iCloud Keychain on, Homeward shares the last server address and token with new installs. Your other devices keep their connections.")
                }
            }

            Section {
                Button(checking ? "Connecting…" : "Connect") { checking = true }
                    .disabled(address.isEmpty || token.isEmpty)
            } footer: {
                if let error { Text(error).foregroundStyle(.red) }
            }
        }
        .disabled(checking)
        .navigationTitle(server == nil ? "Connect to Homeward" : "Change Server or Token")
        .toolbarTitleDisplayMode(.inline)
        .sheet(item: $joining) { JoinView(code: $0, joined: connected).homewardSheet() }
        .onAppear {
            if address.isEmpty { address = server?.absoluteString ?? "" }
        }
        .task(id: checking) {
            if checking { await connect() }
        }
    }

    private var serverAddress: Binding<String> {
        Binding { address } set: { value in
            guard value != address else { return }
            if let code = ServerCode(value) {
                joining = code
                return
            }
            token = ""
            error = nil
            address = value
        }
    }

    #if os(iOS)
    private var website: URL { URL(string: "https://homeward.dhariri.com/")! }

    private func readCode(_ value: String?) {
        guard let value else {
            error = "Check camera access in Settings or enter your server details manually."
            return
        }

        struct Code: Decodable {
            let server: String
            let token: String
        }

        if let code = ServerCode(value) {
            joining = code
            return
        }
        guard let code = try? JSONDecoder().decode(Code.self, from: Data(value.utf8)),
              let connection = try? Connection(address: code.server, token: code.token) else {
            error = "This isn’t a Homeward connection code."
            return
        }

        address = connection.server.absoluteString
        token = connection.token
        error = nil
    }
    #endif

    private func connect() async {
        error = nil
        var advice: String?
        defer { checking = false }

        do {
            let connection = try Connection(address: address, token: token)
            advice = connection.unreachableAdvice
            _ = try await ChatAPI.conversations(connection)
            try Task.checkCancellation()
            try connection.save()
            connected(connection)
        } catch {
            guard !Task.isCancelled else { return }

            let failure = error as? ChatError ?? .unavailable
            self.error = failure == .unavailable ? advice ?? failure.errorDescription : failure.errorDescription
        }
    }
}
