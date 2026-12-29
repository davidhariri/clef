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

    static func message(for error: Error) -> String {
        (error as? KeyProviderError)?.localizedDescription ?? (error as? ChatError ?? .unavailable).localizedDescription
    }
}

struct ProviderKeyRow: View {
    private enum Action {
        case load, remove
    }

    let connection: Connection
    let provider: KeyProvider
    @State private var status: KeyProviderStatus.Status?
    @State private var action: Action? = .load
    @State private var adding = false
    @State private var confirmRemove = false
    @State private var message: String?

    var body: some View {
        ProviderRow(name: provider.name, detail: detail, failure: message, working: action != nil) {
            switch status {
            case .disconnected:
                Button("Add Key…") { adding = true }
            case .connected:
                ProviderMenu(name: provider.name) {
                    Link("Manage Keys", destination: provider.keyPage)
                    Button("Remove Key…", role: .destructive) { confirmRemove = true }
                }
            case .unavailable:
                EmptyView()
            case nil:
                Button("Try Again") { action = .load }
            }
        }
        .sheet(isPresented: $adding) {
            NewProviderKey(connection: connection, provider: provider) { status = $0 }
        }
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

    private var detail: Text {
        switch status {
        case .disconnected: Text("Use an API key")
        case .connected: Text("API key saved")
        case .unavailable: Text("Set HOMEWARD_PROVIDER_KEY on the server to save API keys.")
        case nil: Text(action == nil ? "Couldn’t check" : "Checking…")
        }
    }

    private func perform(_ action: Action) async {
        message = nil
        defer { self.action = nil }

        do {
            let result = switch action {
            case .load: try await ChatAPI.providerKey(connection, provider)
            case .remove: try await ChatAPI.removeProviderKey(connection, provider)
            }
            try Task.checkCancellation()

            status = result.status
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled else { return }
            message = KeyProviderError.message(for: error)
        }
    }
}

private struct NewProviderKey: View {
    let connection: Connection
    let provider: KeyProvider
    let saved: (KeyProviderStatus.Status) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @FocusState private var focused: Bool
    @State private var key = ""
    @State private var saving = false
    @State private var message: String?

    var body: some View {
        NavigationStack {
            SettingsForm {
                Section {
                    SecureField("API key", text: $key, prompt: Text("Paste your API key"))
                        .focused($focused)
                        .privacySensitive()
                        .opacity(scenePhase == .active ? 1 : 0)
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        #endif
                        .autocorrectionDisabled()
                        .submitLabel(.done)
                        .onSubmit { if !key.isEmpty { saving = true } }
                        .onChange(of: key) { message = nil }
                    Link(destination: provider.keyPage) {
                        Label("Get a key", systemImage: "arrow.up.forward").foregroundStyle(Color.brand)
                    }
                } footer: {
                    VStack(alignment: .leading, spacing: 8) {
                        if let message { Text(message).foregroundStyle(.red) }
                        Text(provider.billing)
                        Text("Homeward encrypts the key on your server.")
                    }
                }
            }
            .disabled(saving)
            .navigationTitle("Connect \(provider.name)")
            .toolbarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? "Checking…" : "Connect") { saving = true }.disabled(saving || key.isEmpty)
                }
            }
            .onAppear { focused = true }
            .onDisappear { key = "" }
            .task(id: saving) {
                if saving { await save() }
            }
        }
        .sheetSize(height: 290)
        .interactiveDismissDisabled(saving || !key.isEmpty)
    }

    private func save() async {
        defer { saving = false }

        do {
            let result = try await ChatAPI.saveProviderKey(connection, provider, key: key)
            guard !Task.isCancelled else { return }

            saved(result.status)
            dismiss()
        } catch {
            if !Task.isCancelled { message = KeyProviderError.message(for: error) }
        }
    }
}
