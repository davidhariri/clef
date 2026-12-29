import SwiftUI

struct ProviderSettings: View {
    private enum Action {
        case load, signIn, disconnect
    }

    let server: Server
    let connection: Connection
    @State private var provider: OpenAIProvider?
    @State private var localModels: LocalModelList?
    @State private var action: Action? = .load
    #if os(macOS)
    @State private var cancelSignIn: (() -> Void)?
    @Environment(\.openURL) private var openURL
    #else
    @State private var browser: SignInBrowser?
    #endif
    @State private var confirmDisconnect = false
    @State private var message: String?
    @State private var unsupported = false

    var body: some View {
        SettingsForm {
            Section {
                if let provider {
                    controls(provider)
                } else if action == .load {
                    ProgressView("Checking connection")
                } else if unsupported {
                    Text(OpenAIError.unsupported.localizedDescription)
                } else {
                    Button("Reload") { action = .load }
                }
            } header: {
                Text("OpenAI")
            } footer: {
                VStack(alignment: .leading, spacing: 8) {
                    if let message { Text(message).foregroundStyle(.red) }
                    if provider?.status == .disconnected || provider?.status == .connected {
                        Text("Anyone connected to this server can use your ChatGPT plan or disconnect it.")
                        if provider?.status == .connected {
                            Text("Open an agent’s settings to choose an OpenAI model.")
                        } else {
                            Text("Signing in won’t change any agent’s model.")
                        }
                    }
                }
            }
            .disabled(action != nil)

            if let localModels, localModels.available {
                LocalModelSection(connection: connection, list: localModels, refresh: loadModels)
            }
            ProviderKeySection(connection: connection, provider: .anthropic)
            ProviderKeySection(connection: connection, provider: .google)
            if let offer = server.searchOffer {
                SearchAccountSection(server: server, connection: connection, offer: offer)
            }

            #if os(macOS)
            if let cancelSignIn {
                Section {
                    LabeledContent("Finish signing in with your browser") {
                        Button("Cancel", action: cancelSignIn)
                    }
                }
            }
            #endif
        }
        .navigationTitle("Providers")
        .toolbarTitleDisplayMode(.inline)
        .alert("Disconnect ChatGPT?", isPresented: $confirmDisconnect) {
            Button("Cancel", role: .cancel) {}
            Button("Disconnect", role: .destructive) { action = .disconnect }
        } message: {
            Text("This disconnects ChatGPT for everyone on this server. All agents using your plan will need a new model.")
        }
        #if os(macOS)
        .onDisappear { cancelSignIn?() }
        #else
        .sheet(item: $browser) { browser in
            browser
                .presentationCompactAdaptation(.sheet)
                .onDisappear(perform: browser.cancel)
        }
        #endif
        .task { await server.refreshConnections(of: nil) }
        .task {
            await loadModels()
            while !Task.isCancelled, localModels?.available == true {
                try? await Task.sleep(for: .seconds(2))
                await loadModels()
            }
        }
        .task(id: action) {
            if let action { await perform(action) }
        }
    }

    @ViewBuilder
    private func controls(_ provider: OpenAIProvider) -> some View {
        switch provider.status {
        case .disconnected:
            Button(action == .signIn ? "Connecting…" : "Continue with ChatGPT") { action = .signIn }
        case .connected:
            LabeledContent("ChatGPT plan", value: "Connected")
            if let email = provider.email {
                Text(verbatim: email).privacySensitive()
            }
            Link("Manage usage", destination: URL(string: "https://chatgpt.com/settings/usage")!)
            Button(action == .disconnect ? "Disconnecting…" : "Disconnect ChatGPT", role: .destructive) {
                confirmDisconnect = true
            }
            .destructiveText()
        case .serverManaged:
            Text("This server uses an OpenAI API key. Remove the key on the server to sign in with ChatGPT.")
        case .unavailable:
            Text("Set HOMEWARD_PROVIDER_KEY on the server to enable sign-in with ChatGPT.")
        }
    }

    private func loadModels() async {
        if let latest = try? await ChatAPI.localModels(connection) { localModels = latest }
    }

    private func perform(_ action: Action) async {
        message = nil
        defer { self.action = nil }

        do {
            let result: OpenAIProvider
            switch action {
            case .load, .disconnect:
                result = try await ChatAPI.openAIProvider(connection, disconnect: action == .disconnect)
            case .signIn:
                let callback = try await signIn()
                try Task.checkCancellation()
                result = try await ChatAPI.connectOpenAI(connection, callback: callback)
            }
            try Task.checkCancellation()

            provider = result
            if result.revoked == false {
                message = "Homeward disconnected, but couldn’t revoke access. Remove Homeward’s access in ChatGPT settings."
            }
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled else { return }
            if let error = error as? OpenAIError {
                unsupported = error == .unsupported
                if unsupported || error == .conflict { provider = nil }
                if !unsupported { message = error.localizedDescription }
            } else {
                provider = nil
                message = (error as? ChatError ?? .unavailable).localizedDescription
            }
        }
    }

    private func signIn() async throws -> OpenAICallback {
        let signIn = OpenAISignIn()
        defer { endSignIn() }

        return try await signIn.authorize { port in
            try await ChatAPI.openAISignIn(connection, port: port)
        } open: { url in
            #if os(macOS)
            cancelSignIn = signIn.cancel
            openURL(url)
            #else
            browser = SignInBrowser(url: url, cancel: signIn.cancel)
            #endif
        }
    }

    private func endSignIn() {
        #if os(macOS)
        cancelSignIn = nil
        NSApp.activate()
        #else
        browser = nil
        #endif
    }
}
