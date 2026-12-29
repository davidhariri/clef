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
            ProviderRow(name: offer.name, detail: detail, failure: message, working: action != nil) {
                if signedIn {
                    ProviderMenu(name: offer.name) {
                        Link("Manage Usage", destination: URL(string: "https://dashboard.exa.ai/billing")!)
                        Button("Disconnect…", role: .destructive) { confirmDisconnect = true }
                    }
                } else {
                    Button("Sign In") { action = .signIn }
                }
            }
        } header: {
            Text("Web search")
        }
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

    private var signedIn: Bool { account?.signedIn == true && account?.status == .ready }

    private var detail: Text {
        signedIn ? Text("Connected") : Text("Works without an account. A free one raises the limits.")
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
