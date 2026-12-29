import AuthenticationServices
import SwiftUI

struct SearchAccountSection: View {
    private enum Action {
        case signIn, disconnect
    }

    let server: Server
    let connection: Connection
    let offer: ConnectionOffer
    @Environment(\.webAuthenticationSession) private var browser
    @State private var action: Action?
    @State private var confirmDisconnect = false
    @State private var message: String?

    var body: some View {
        Section {
            if let account, account.signedIn, account.status == .ready {
                LabeledContent("\(offer.name) account", value: "Connected")
                Link("Manage usage", destination: URL(string: "https://dashboard.exa.ai/billing")!)
                Button(action == .disconnect ? "Disconnecting…" : "Disconnect \(offer.name)", role: .destructive) {
                    confirmDisconnect = true
                }
                .destructiveText()
            } else {
                Button(action == .signIn ? "Connecting…" : "Sign in to \(offer.name)") { action = .signIn }
            }
        } header: {
            Text("Web Search")
        } footer: {
            VStack(alignment: .leading, spacing: 8) {
                if let message { Text(message).foregroundStyle(.red) }
                if account?.signedIn == true {
                    Text("Searches use this account. Anyone connected to this server can use it or disconnect it.")
                } else {
                    Text("Search works without an account, but \(offer.name) limits it. A free account includes monthly searches for all agents on this server.")
                }
            }
        }
        .disabled(action != nil)
        .alert("Disconnect \(offer.name)?", isPresented: $confirmDisconnect) {
            Button("Cancel", role: .cancel) {}
            Button("Disconnect", role: .destructive) { action = .disconnect }
        } message: {
            Text("Agents can still search, with the limits of searching without an account.")
        }
        .task(id: action) {
            if let action { await perform(action) }
        }
    }

    private var account: AgentConnection? {
        server.connection(at: offer.url, for: nil)
    }

    private func perform(_ action: Action) async {
        message = nil
        defer { self.action = nil }

        do {
            switch action {
            case .signIn:
                try await ConnectionSignIn(server: server, connection: connection, browser: browser, agent: nil).connect(offer)
            case .disconnect:
                if let account { try await ChatAPI.changeConnection(connection, .remove(account.id)) }
            }
        } catch is CancellationError {
            return
        } catch {
            if !Task.isCancelled { message = ConnectionError.message(for: error) }
        }
        await server.refreshConnections(of: nil)
    }
}
