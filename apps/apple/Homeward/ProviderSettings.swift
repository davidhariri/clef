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
                account
                ProviderKeyRow(connection: connection, provider: .anthropic)
                ProviderKeyRow(connection: connection, provider: .google)
            } header: {
                Text("Models")
            } footer: {
                Text("Pick a model in each agent’s settings. Anyone connected to this server can use or remove these accounts.")
            }

            if let localModels, localModels.available {
                LocalModelSection(connection: connection, list: localModels, refresh: loadModels)
            }

            if let offer = server.searchOffer {
                SearchAccountSection(server: server, connection: connection, offer: offer)
            }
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

    private var account: some View {
        ProviderRow(name: "ChatGPT", detail: detail, failure: message, working: working) {
            #if os(macOS)
            if let cancelSignIn {
                Button("Cancel", action: cancelSignIn)
            } else {
                accountButton
            }
            #else
            accountButton
            #endif
        }
    }

    @ViewBuilder
    private var accountButton: some View {
        switch provider?.status {
        case .disconnected:
            Button("Sign In") { action = .signIn }
        case .connected:
            ProviderMenu(name: "ChatGPT") {
                Link("Manage Usage", destination: URL(string: "https://chatgpt.com/settings/usage")!)
                Button("Disconnect…", role: .destructive) { confirmDisconnect = true }
            }
        case .serverManaged, .unavailable:
            EmptyView()
        case nil:
            if !unsupported { Button("Try Again") { action = .load } }
        }
    }

    private var working: Bool {
        #if os(macOS)
        action != nil && cancelSignIn == nil
        #else
        action != nil
        #endif
    }

    private var detail: Text {
        #if os(macOS)
        if cancelSignIn != nil { return Text("Finish signing in with your browser") }
        #endif

        switch provider?.status {
        case .disconnected: return Text("Use the plan you already have")
        case .connected: return Text(verbatim: provider?.email ?? "Connected")
        case .serverManaged: return Text("This server uses an OpenAI API key. Remove the key on the server to sign in with ChatGPT.")
        case .unavailable: return Text("Set HOMEWARD_PROVIDER_KEY on the server to sign in with ChatGPT.")
        case nil: return Text(unsupported ? OpenAIError.unsupported.localizedDescription : action == nil ? "Couldn’t check" : "Checking…")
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
