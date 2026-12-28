import SwiftUI

enum KeyProvider: String, Sendable {
    case anthropic, google

    var name: String {
        switch self {
        case .anthropic: "Claude"
        case .google: "Gemini"
        }
    }

    var keyPage: URL {
        switch self {
        case .anthropic: URL(string: "https://platform.claude.com/keys/api-keys")!
        case .google: URL(string: "https://aistudio.google.com/apikey")!
        }
    }

    var billing: LocalizedStringKey {
        switch self {
        case .anthropic: "Anthropic bills this key separately from your Claude plan. Max, Ultra, and Team plans include [monthly API credits](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers) that you can claim."
        case .google: "Google bills this key separately from your Google AI plan. Without billing, Google can use your chats to [improve its products](https://ai.google.dev/gemini-api/terms#unpaid-services)."
        }
    }
}

struct KeyProviderStatus: Decodable, Sendable {
    enum Status: String, Decodable, Sendable {
        case disconnected, connected, unavailable
    }

    let status: Status
}

enum KeyProviderError: LocalizedError {
    case rejected, unsupported, conflict, noModels, providerFailed

    var errorDescription: String? {
        switch self {
        case .rejected: "This key wasn’t accepted. Copy the whole API key and try again."
        case .unsupported: "Update your Homeward server to use an API key here."
        case .conflict: "Set HOMEWARD_PROVIDER_KEY on the server to save API keys."
        case .noModels: "This key has no models that work with Homeward."
        case .providerFailed: "Homeward couldn’t check this key. Try again later."
        }
    }
}

struct ProviderKeySection: View {
    private enum Action {
        case load, save, remove
    }

    let connection: Connection
    let provider: KeyProvider
    @Environment(\.scenePhase) private var scenePhase
    @State private var status: KeyProviderStatus.Status?
    @State private var action: Action? = .load
    @State private var key = ""
    @State private var confirmRemove = false
    @State private var message: String?

    var body: some View {
        Section {
            if let status {
                controls(status)
            } else if action == .load {
                ProgressView("Checking connection")
            } else {
                Button("Reload") { action = .load }
            }
        } header: {
            Text(verbatim: provider.name)
        } footer: {
            VStack(alignment: .leading, spacing: 8) {
                if let message { Text(message).foregroundStyle(.red) }
                if status == .disconnected || status == .connected {
                    Text("Homeward encrypts the key on your server. Anyone connected to this server can use it or remove it.")
                    Text(provider.billing)
                }
            }
        }
        .disabled(action != nil)
        .alert("Remove \(provider.name) key?", isPresented: $confirmRemove) {
            Button("Cancel", role: .cancel) {}
            Button("Remove", role: .destructive) { action = .remove }
        } message: {
            Text("All agents using \(provider.name) on this server will need a new model.")
        }
        .task(id: action) {
            if let action { await perform(action) }
        }
    }

    private var keyPrompt: Text {
        #if os(macOS)
        Text("API key")
        #else
        Text("2. Paste the key")
        #endif
    }

    @ViewBuilder
    private func controls(_ status: KeyProviderStatus.Status) -> some View {
        switch status {
        case .disconnected:
            Link("1. Create an API key", destination: provider.keyPage)
            SecureField("2. Paste the key", text: $key, prompt: keyPrompt)
                #if os(macOS)
                .textFieldStyle(.roundedBorder)
                #endif
                .privacySensitive()
                .opacity(scenePhase == .active ? 1 : 0)
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
                .autocorrectionDisabled()
                .submitLabel(.done)
                .onSubmit { if !key.isEmpty { action = .save } }
            Button(action == .save ? "Checking key…" : "Connect \(provider.name)") { action = .save }
                .disabled(key.isEmpty)
        case .connected:
            LabeledContent("API key", value: "Connected")
            Link("Manage keys", destination: provider.keyPage)
            Button(action == .remove ? "Removing…" : "Remove Key", role: .destructive) { confirmRemove = true }
                .destructiveText()
        case .unavailable:
            Text("Set HOMEWARD_PROVIDER_KEY on the server to save API keys.")
        }
    }

    private func perform(_ action: Action) async {
        message = nil
        defer { self.action = nil }

        do {
            let result = switch action {
            case .load: try await ChatAPI.providerKey(connection, provider)
            case .save: try await ChatAPI.saveProviderKey(connection, provider, key: key)
            case .remove: try await ChatAPI.removeProviderKey(connection, provider)
            }
            try Task.checkCancellation()

            status = result.status
            key = ""
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled else { return }
            message = (error as? KeyProviderError)?.localizedDescription
                ?? (error as? ChatError ?? .unavailable).localizedDescription
        }
    }
}
