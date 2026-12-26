import SafariServices
import SwiftUI

struct ProviderSettings: View {
    private enum Action {
        case load, signIn, disconnect
    }

    let connection: Connection
    @State private var provider: OpenAIProvider?
    @State private var action: Action? = .load
    @State private var browser: SignInBrowser?
    @State private var confirmDisconnect = false
    @State private var message: String?
    @State private var unsupported = false

    var body: some View {
        Form {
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
                            Text("Tap an agent’s name in chat to choose an OpenAI model.")
                        } else {
                            Text("Signing in won’t change any agent’s model.")
                        }
                    }
                }
            }
            .disabled(action != nil)
        }
        .navigationTitle("Providers")
        .navigationBarTitleDisplayMode(.inline)
        .alert("Disconnect ChatGPT?", isPresented: $confirmDisconnect) {
            Button("Cancel", role: .cancel) {}
            Button("Disconnect", role: .destructive) { action = .disconnect }
        } message: {
            Text("This disconnects ChatGPT for everyone on this server. All agents using your plan will need a new model.")
        }
        .sheet(item: $browser) { browser in
            browser
                .presentationCompactAdaptation(.sheet)
                .onDisappear(perform: browser.cancel)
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
        case .serverManaged:
            Text("This server uses an OpenAI API key. Remove the key on the server to sign in with ChatGPT.")
        case .unavailable:
            Text("Set CLEF_PROVIDER_KEY on the server to enable sign-in with ChatGPT.")
        }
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
                message = "Clef disconnected, but couldn’t revoke access. Remove Clef’s access in ChatGPT settings."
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
        defer { browser = nil }

        return try await signIn.authorize { port in
            try await ChatAPI.openAISignIn(connection, port: port)
        } open: { url in
            browser = SignInBrowser(url: url, cancel: signIn.cancel)
        }
    }
}

private struct SignInBrowser: UIViewControllerRepresentable, Identifiable {
    let id = UUID()
    let url: URL
    let cancel: () -> Void

    func makeUIViewController(context: Context) -> SFSafariViewController {
        let browser = SFSafariViewController(url: url)
        browser.dismissButtonStyle = .cancel
        return browser
    }

    func updateUIViewController(_ browser: SFSafariViewController, context: Context) {}
}
