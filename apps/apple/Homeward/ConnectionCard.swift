import AuthenticationServices
import SwiftUI

struct ConnectionCard: View {
    let offer: ConnectionOffer
    let entry: String
    let agent: String?
    let api: ChatAPI?
    let server: Server
    @Environment(\.webAuthenticationSession) private var browser
    @State private var working = false
    @State private var checked = false
    @State private var failure: String?
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 28

    var body: some View {
        MessageActionCard(
            icon: SiteIcon(host: offer.site, name: offer.name, size: size, corner: size * 0.29,
                           source: api.map { .message($0, entry: entry) }),
            title: offer.name,
            detail: offer.reason ?? offer.host,
            action: action,
            outcome: outcome,
            label: "\(finished ? outcome : action) \(offer.name)",
            finished: finished,
            working: working,
            checking: server.connections(of: agent) == nil && !checked
        ) { connect() }
        .disabled(api == nil || working)
        .animation(.easeOut(duration: 0.2), value: finished)
        .task(id: api != nil) {
            guard api != nil else { return }
            await server.refreshConnection(at: offer.url, for: agent)
            checked = true
        }
        .alert("Couldn’t Connect \(offer.name)", isPresented: Binding(
            get: { failure != nil }, set: { if !$0 { failure = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(failure ?? "")
        }
    }

    private var service: AgentConnection? {
        server.connection(at: offer.url, for: agent)
    }

    private var wantsAccount: Bool { offer.signIn == true && service?.canSignIn != false }

    private var finished: Bool {
        guard let service, service.status == .ready else { return false }
        return !wantsAccount || service.signedIn
    }

    private var outcome: String { wantsAccount ? "Signed In" : "Connected" }

    private var action: String {
        service == nil && offer.signIn != true ? "Connect" : "Sign In"
    }

    private func connect() {
        guard let api, !working else { return }
        working = true
        Task {
            defer { working = false }
            do {
                try await ConnectionSignIn(server: server, connection: api.connection, browser: browser, agent: api.id, continues: true)
                    .connect(offer)
            } catch is CancellationError {
            } catch {
                failure = ConnectionError.message(for: error)
            }
        }
    }
}
