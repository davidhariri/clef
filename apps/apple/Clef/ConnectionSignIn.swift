import AuthenticationServices
import SwiftUI

@MainActor
struct ConnectionSignIn {
    let server: Server
    let connection: Connection
    let browser: WebAuthenticationSession
    var agent: String? = nil

    func connect(_ offer: ConnectionOffer) async throws {
        let wantsAccount = offer.signIn == true
        let known = server.connections?.first { $0.url == offer.url }
        let added = if let known { known } else {
            try await send(.add(name: offer.name, url: offer.url.absoluteString, agent: agent, signIn: wantsAccount))
        }

        guard let added, added.canSignIn, !added.signedIn || added.status == .signIn,
              added.status == .signIn || wantsAccount else { return }
        try await signIn(added)
    }

    func signIn(_ service: AgentConnection) async throws {
        guard let page = try await send(.startSignIn(service.id, agent: agent))?.signInUrl else { return }
        guard page.scheme == "https" || ["127.0.0.1", "localhost"].contains(page.host()) else {
            throw ConnectionError.signInFailed
        }

        let callback: URL
        do {
            callback = try await browser.authenticate(using: page, callback: .customScheme("clef"), additionalHeaderFields: [:])
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            throw CancellationError()
        } catch {
            throw ConnectionError.signInFailed
        }
        try await send(.finishSignIn(service.id, callback: callback, agent: agent))
    }

    @discardableResult
    private func send(_ change: ConnectionChange) async throws -> AgentConnection? {
        let result = try await ChatAPI.changeConnection(connection, change)
        await server.refreshConnections()
        return result
    }
}
