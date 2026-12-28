import SwiftUI

struct ConnectionView: View {
    var server: URL?
    let connected: (Connection) -> Void
    @State private var address = ""
    @State private var token = ""
    @State private var checking = false
    @State private var error: String?

    var body: some View {
        SettingsForm {
            #if os(iOS)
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

            #if os(iOS)
            if server == nil {
                Section {
                    Link("Get Homeward for Mac", destination: website)
                } footer: {
                    Text("Your agents run on your own computer. Set up Homeward there first, then connect this device to it.")
                }
            }
            #endif
        }
        .disabled(checking)
        .navigationTitle(server == nil ? "Connect to Homeward" : "Change Server or Token")
        .toolbarTitleDisplayMode(.inline)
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
            token = ""
            error = nil
            address = value
        }
    }

    #if os(iOS)
    private var website: URL { URL(string: "https://davidhariri.github.io/homeward/")! }

    private func readCode(_ value: String?) {
        guard let value else {
            error = "Check camera access in Settings or enter your server details manually."
            return
        }

        struct Code: Decodable {
            let server: String
            let token: String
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
        defer { checking = false }

        do {
            let connection = try Connection(address: address, token: token)
            _ = try await ChatAPI.conversations(connection)
            try Task.checkCancellation()
            try connection.save()
            connected(connection)
        } catch {
            if !Task.isCancelled { self.error = (error as? ChatError ?? .unavailable).errorDescription }
        }
    }
}
